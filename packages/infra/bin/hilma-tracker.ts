#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { HilmaBackendStack } from '../lib/backend-stack';
import { HilmaWebStack } from '../lib/web-stack';

const app = new App();

const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION ?? 'eu-north-1';
const env = { account, region };

const hilmaApiKeyParamName =
  app.node.tryGetContext('hilmaApiKeyParamName') ??
  process.env.HILMA_API_KEY_PARAM_NAME ??
  '/hilma-tracker/hilma-api-key';

const bedrockModelId =
  app.node.tryGetContext('bedrockModelId') ??
  process.env.BEDROCK_MODEL_ID ??
  'eu.amazon.nova-lite-v1:0';

const cpvFilterRaw =
  app.node.tryGetContext('cpvFilterMode') ?? process.env.HILMA_CPV_FILTER ?? 'native';
const cpvFilterMode: 'off' | 'native' = cpvFilterRaw === 'off' ? 'off' : 'native';

const alarmEmailRaw = app.node.tryGetContext('alarmEmail') ?? process.env.ALARM_EMAIL;
const alarmEmail = typeof alarmEmailRaw === 'string' && alarmEmailRaw.trim() ? alarmEmailRaw.trim() : undefined;

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

const apiThrottleRateLimit = optionalNumber(
  app.node.tryGetContext('apiThrottleRateLimit') ?? process.env.API_THROTTLE_RATE_LIMIT,
);
const apiThrottleBurstLimit = optionalNumber(
  app.node.tryGetContext('apiThrottleBurstLimit') ?? process.env.API_THROTTLE_BURST_LIMIT,
);
const apiReservedConcurrency = optionalNumber(
  app.node.tryGetContext('apiReservedConcurrency') ?? process.env.API_RESERVED_CONCURRENCY,
);
const workerReservedConcurrency = optionalNumber(
  app.node.tryGetContext('workerReservedConcurrency') ?? process.env.WORKER_RESERVED_CONCURRENCY,
);

const backend = new HilmaBackendStack(app, 'HilmaBackendStack', {
  env,
  description: 'Hilma Tracker backend (DynamoDB, S3, SQS, Lambda, Bedrock, HTTP API)',
  hilmaApiKeyParamName,
  bedrockModelId,
  cpvFilterMode,
  alarmEmail,
  apiThrottleRateLimit,
  apiThrottleBurstLimit,
  apiReservedConcurrency,
  workerReservedConcurrency,
});

new HilmaWebStack(app, 'HilmaWebStack', {
  env,
  description: 'Hilma Tracker web (S3 + CloudFront with /api/* proxy)',
  apiDomain: backend.apiDomain,
});
