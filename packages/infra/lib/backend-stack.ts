import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ssm from 'aws-cdk-lib/aws-ssm';

export interface HilmaBackendStackProps extends StackProps {
  /** Name of the SSM SecureString parameter that stores the Hilma API subscription key. */
  hilmaApiKeyParamName: string;
  /** Bedrock model or inference profile id, e.g. eu.amazon.nova-lite-v1:0 */
  bedrockModelId: string;
  /** 'native' tries to filter CPV codes server-side in the Hilma search API, 'off' filters in Lambda. */
  cpvFilterMode?: 'off' | 'native';
  /** Optional email address for CloudWatch alarm notifications. */
  alarmEmail?: string;
  /** API Gateway stage throttle: sustained requests per second (default 10). */
  apiThrottleRateLimit?: number;
  /** API Gateway stage throttle: burst size (default 50). */
  apiThrottleBurstLimit?: number;
  /** Reserved concurrency for the API Lambda (caps parallel invocations, default 10). */
  apiReservedConcurrency?: number;
  /** Reserved concurrency for the SQS worker Lambda (default 2; raise for large backfills). */
  workerReservedConcurrency?: number;
}

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_SRC = path.resolve(CURRENT_DIR, '../../../apps/backend/src');

export class HilmaBackendStack extends Stack {
  public readonly apiEndpoint: string;
  /** API Gateway host without scheme (for CloudFront origin domain), safe as a cross-stack token. */
  public readonly apiDomain: string;

  constructor(scope: Construct, id: string, props: HilmaBackendStackProps) {
    super(scope, id, props);

    // ------------------------------------------------------------------
    // DynamoDB tables (on-demand, cheap for a hobby project)
    // ------------------------------------------------------------------
    const noticesTable = new dynamodb.Table(this, 'NoticesTable', {
      partitionKey: { name: 'noticeId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const awardsTable = new dynamodb.Table(this, 'AwardsTable', {
      partitionKey: { name: 'noticeId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'awardKey', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    awardsTable.addGlobalSecondaryIndex({
      indexName: 'CompanyAwards',
      partitionKey: { name: 'companyId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'publishedDate', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });
    awardsTable.addGlobalSecondaryIndex({
      indexName: 'AwardsFeed',
      partitionKey: { name: 'feedKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'feedSort', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // Currently open IT procurement notices (ContractNotices with future deadline).
    const openNoticesTable = new dynamodb.Table(this, 'OpenNoticesTable', {
      partitionKey: { name: 'noticeId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
      timeToLiveAttribute: 'expiresAt',
    });
    openNoticesTable.addGlobalSecondaryIndex({
      indexName: 'OpenNoticesFeed',
      partitionKey: { name: 'feedKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'feedSort', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const companiesTable = new dynamodb.Table(this, 'CompaniesTable', {
      partitionKey: { name: 'companyId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    companiesTable.addGlobalSecondaryIndex({
      indexName: 'CompaniesRecent',
      partitionKey: { name: 'recentKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'recentSort', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });
    companiesTable.addGlobalSecondaryIndex({
      indexName: 'CompaniesSummaryDue',
      partitionKey: { name: 'summaryDueKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'companyId', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const syncStateTable = new dynamodb.Table(this, 'SyncStateTable', {
      partitionKey: { name: 'key', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // ------------------------------------------------------------------
    // Raw XML archive (S3) and ingestion queue (SQS + DLQ)
    // ------------------------------------------------------------------
    const rawBucket = new s3.Bucket(this, 'RawNoticeBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [
        {
          id: 'expire-raw-notices',
          expiration: Duration.days(400),
          abortIncompleteMultipartUploadAfter: Duration.days(7),
        },
      ],
    });

    const dlq = new sqs.Queue(this, 'IngestDlq', {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const ingestQueue = new sqs.Queue(this, 'IngestQueue', {
      visibilityTimeout: Duration.minutes(6),
      retentionPeriod: Duration.days(7),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const hilmaKeyParam = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      'HilmaApiKeyParam',
      { parameterName: props.hilmaApiKeyParamName },
    );

    const commonEnv: Record<string, string> = {
      NOTICES_TABLE: noticesTable.tableName,
      AWARDS_TABLE: awardsTable.tableName,
      COMPANIES_TABLE: companiesTable.tableName,
      OPEN_NOTICES_TABLE: openNoticesTable.tableName,
      SYNC_STATE_TABLE: syncStateTable.tableName,
      HILMA_API_KEY_PARAM_NAME: props.hilmaApiKeyParamName,
      BEDROCK_MODEL_ID: props.bedrockModelId,
    };

    const createLogGroup = (name: string) =>
      new logs.LogGroup(this, `${name}LogGroup`, {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      });

    // ------------------------------------------------------------------
    // Sync: Hilma search -> dedupe -> SQS
    // ------------------------------------------------------------------
    const syncFunction = new NodejsFunction(this, 'SyncFunction', {
      functionName: 'hilma-tracker-sync',
      entry: path.join(BACKEND_SRC, 'sync.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      timeout: Duration.minutes(10),
      memorySize: 512,
      reservedConcurrentExecutions: 1,
      logGroup: createLogGroup('Sync'),
      environment: {
        ...commonEnv,
        INGEST_QUEUE_URL: ingestQueue.queueUrl,
        SYNC_OVERLAP_HOURS: '48',
        SYNC_DEFAULT_LOOKBACK_DAYS: '7',
        SYNC_MAX_PAGES: '200',
        HILMA_CPV_FILTER: props.cpvFilterMode ?? 'native',
      },
      bundling: { minify: false },
    });
    noticesTable.grantReadWriteData(syncFunction);
    syncStateTable.grantReadWriteData(syncFunction);
    ingestQueue.grantSendMessages(syncFunction);
    hilmaKeyParam.grantRead(syncFunction);

    // ------------------------------------------------------------------
    // Open-notice sync: Hilma ContractNotices (currently open IT tenders) -> DynamoDB
    // ------------------------------------------------------------------
    const openSyncFunction = new NodejsFunction(this, 'OpenSyncFunction', {
      functionName: 'hilma-tracker-open-sync',
      entry: path.join(BACKEND_SRC, 'open-sync.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      timeout: Duration.minutes(10),
      memorySize: 512,
      reservedConcurrentExecutions: 1,
      logGroup: createLogGroup('OpenSync'),
      environment: {
        ...commonEnv,
        OPEN_SYNC_LOOKBACK_DAYS: '365',
        OPEN_SYNC_MAX_PAGES: '200',
        HILMA_CPV_FILTER: props.cpvFilterMode ?? 'native',
      },
      bundling: { minify: false },
    });
    openNoticesTable.grantReadWriteData(openSyncFunction);
    hilmaKeyParam.grantRead(openSyncFunction);

    // ------------------------------------------------------------------
    // Worker: fetch eForms XML -> parse winners -> DynamoDB
    // ------------------------------------------------------------------
    const workerFunction = new NodejsFunction(this, 'WorkerFunction', {
      functionName: 'hilma-tracker-worker',
      entry: path.join(BACKEND_SRC, 'worker.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      timeout: Duration.minutes(5),
      memorySize: 512,
      reservedConcurrentExecutions: props.workerReservedConcurrency ?? 2,
      logGroup: createLogGroup('Worker'),
      environment: {
        ...commonEnv,
        RAW_BUCKET: rawBucket.bucketName,
      },
      bundling: { minify: false },
    });
    workerFunction.addEventSource(
      new SqsEventSource(ingestQueue, { batchSize: 1, reportBatchItemFailures: true }),
    );
    noticesTable.grantReadWriteData(workerFunction);
    awardsTable.grantReadWriteData(workerFunction);
    companiesTable.grantReadWriteData(workerFunction);
    rawBucket.grantPut(workerFunction);
    hilmaKeyParam.grantRead(workerFunction);

    // ------------------------------------------------------------------
    // Summary: Bedrock-generated company summaries (daily)
    // ------------------------------------------------------------------
    const summaryFunction = new NodejsFunction(this, 'SummaryFunction', {
      functionName: 'hilma-tracker-summary',
      entry: path.join(BACKEND_SRC, 'summary.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      timeout: Duration.minutes(10),
      memorySize: 512,
      reservedConcurrentExecutions: 1,
      logGroup: createLogGroup('Summary'),
      environment: {
        ...commonEnv,
        SUMMARY_BATCH_SIZE: '40',
        SUMMARY_CONCURRENCY: '4',
      },
      bundling: { minify: false },
    });
    companiesTable.grantReadWriteData(summaryFunction);
    awardsTable.grantReadData(summaryFunction);
    summaryFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: bedrockModelResources(props.bedrockModelId, this.region, this.account),
      }),
    );

    // ------------------------------------------------------------------
    // API: public GET endpoints for the React app
    // ------------------------------------------------------------------
    const apiFunction = new NodejsFunction(this, 'ApiFunction', {
      functionName: 'hilma-tracker-api',
      entry: path.join(BACKEND_SRC, 'api.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      timeout: Duration.seconds(30),
      memorySize: 256,
      // Caps parallel invocations so abusive traffic cannot scale Lambda costs without bound.
      reservedConcurrentExecutions: props.apiReservedConcurrency ?? 10,
      logGroup: createLogGroup('Api'),
      environment: { ...commonEnv },
      bundling: { minify: false },
    });
    companiesTable.grantReadData(apiFunction);
    awardsTable.grantReadData(apiFunction);
    openNoticesTable.grantReadData(apiFunction);
    syncStateTable.grantReadData(apiFunction);

    const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      apiName: 'hilma-tracker-api',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [apigwv2.CorsHttpMethod.GET, apigwv2.CorsHttpMethod.OPTIONS],
        allowHeaders: ['content-type'],
      },
    });
    const apiIntegration = new HttpLambdaIntegration('ApiIntegration', apiFunction);
    for (const routePath of ['/api/companies', '/api/companies/{companyId}', '/api/awards', '/api/open-notices', '/api/dashboard', '/api/meta']) {
      httpApi.addRoutes({
        path: routePath,
        methods: [apigwv2.HttpMethod.GET],
        integration: apiIntegration,
      });
    }
    this.apiEndpoint = httpApi.apiEndpoint;
    this.apiDomain = `${httpApi.httpApiId}.execute-api.${this.region}.${this.urlSuffix}`;

    // Rate limiting layer 1: API Gateway HTTP API stage throttling (sustained rate + burst).
    // HTTP API L2 does not expose throttling yet, so configure the default stage via L1.
    const defaultStage = httpApi.defaultStage;
    if (!defaultStage) throw new Error('HTTP API default stage was not created.');
    const cfnStage = defaultStage.node.defaultChild as apigwv2.CfnStage;
    cfnStage.defaultRouteSettings = {
      throttlingRateLimit: props.apiThrottleRateLimit ?? 10,
      throttlingBurstLimit: props.apiThrottleBurstLimit ?? 50,
    };

    // ------------------------------------------------------------------
    // Schedules (EventBridge Scheduler, UTC)
    // ------------------------------------------------------------------
    new scheduler.Schedule(this, 'SyncSchedule', {
      schedule: scheduler.ScheduleExpression.cron({ minute: '0', hour: '0/6' }),
      target: new schedulerTargets.LambdaInvoke(syncFunction, { retryAttempts: 1 }),
      description: 'Hilma search sync (IT award notices) every 6 hours',
    });

    new scheduler.Schedule(this, 'OpenSyncSchedule', {
      schedule: scheduler.ScheduleExpression.cron({ minute: '15', hour: '0/6' }),
      target: new schedulerTargets.LambdaInvoke(openSyncFunction, { retryAttempts: 1 }),
      description: 'Hilma open IT tender sync every 6 hours (12 kk publication window)',
    });

    new scheduler.Schedule(this, 'SummarySchedule', {
      schedule: scheduler.ScheduleExpression.cron({ minute: '0', hour: '5' }),
      target: new schedulerTargets.LambdaInvoke(summaryFunction, { retryAttempts: 1 }),
      description: 'AI summaries for companies with new awards (daily)',
    });

    // ------------------------------------------------------------------
    // Alarms (DLQ + sync failures) -> SNS topic
    // ------------------------------------------------------------------
    const alarmTopic = new sns.Topic(this, 'AlarmTopic', { displayName: 'Hilma Tracker alarms' });
    if (props.alarmEmail) {
      alarmTopic.addSubscription(new subscriptions.EmailSubscription(props.alarmEmail));
    }

    const dlqAlarm = new cloudwatch.Alarm(this, 'DlqAlarm', {
      alarmName: 'hilma-tracker-dlq-not-empty',
      alarmDescription: 'Hilma ingestion DLQ has messages',
      metric: dlq.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
        statistic: 'Maximum',
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    dlqAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

    const syncErrorsAlarm = new cloudwatch.Alarm(this, 'SyncErrorsAlarm', {
      alarmName: 'hilma-tracker-sync-errors',
      alarmDescription: 'Sync Lambda failed',
      metric: syncFunction.metricErrors({ period: Duration.minutes(15), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    syncErrorsAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

    const openSyncErrorsAlarm = new cloudwatch.Alarm(this, 'OpenSyncErrorsAlarm', {
      alarmName: 'hilma-tracker-open-sync-errors',
      alarmDescription: 'Open tender sync Lambda failed',
      metric: openSyncFunction.metricErrors({ period: Duration.minutes(15), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    openSyncErrorsAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

    const apiThrottlesAlarm = new cloudwatch.Alarm(this, 'ApiThrottlesAlarm', {
      alarmName: 'hilma-tracker-api-throttles',
      alarmDescription: 'API Lambda throttled (traffic spike or abuse)',
      metric: apiFunction.metricThrottles({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 5,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    apiThrottlesAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

    // ------------------------------------------------------------------
    // Outputs
    // ------------------------------------------------------------------
    new CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint, description: 'HTTP API base URL' });
    new CfnOutput(this, 'SyncFunctionName', { value: syncFunction.functionName });
    new CfnOutput(this, 'OpenSyncFunctionName', { value: openSyncFunction.functionName });
    new CfnOutput(this, 'SummaryFunctionName', { value: summaryFunction.functionName });
    new CfnOutput(this, 'WorkerFunctionName', { value: workerFunction.functionName });
    new CfnOutput(this, 'RawBucketName', { value: rawBucket.bucketName });
    new CfnOutput(this, 'IngestQueueUrl', { value: ingestQueue.queueUrl });
    new CfnOutput(this, 'AlarmTopicArn', { value: alarmTopic.topicArn });
  }
}

function bedrockModelResources(modelId: string, region: string, account: string): string[] {
  const isProfile = /^(eu|us|global|apac)\./.test(modelId);
  const baseModelId = isProfile ? modelId.replace(/^(eu|us|global|apac)\./, '') : modelId;
  const resources = [`arn:aws:bedrock:*::foundation-model/${baseModelId}`];
  if (isProfile) resources.push(`arn:aws:bedrock:${region}:${account}:inference-profile/${modelId}`);
  return resources;
}

