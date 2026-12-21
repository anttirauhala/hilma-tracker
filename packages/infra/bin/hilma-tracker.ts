#!/usr/bin/env node
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import { config as loadDotenv } from 'dotenv';
import { HilmaBackendStack } from '../lib/backend-stack';
import { HilmaWebStack } from '../lib/web-stack';

// Load the gitignored repo-root .env so local settings such as WEB_AUTH_PASSWORD
// work without exporting them in the shell. Existing env vars take precedence.
loadDotenv({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env'),
  quiet: true,
});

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

// Optional lightweight access gate: HTTP Basic Auth verified at the edge by a
// CloudFront Function. Enabled when a password is provided; otherwise the gate is
// skipped and a warning is printed.
const webAuthUserRaw =
  app.node.tryGetContext('webAuthUser') ?? process.env.WEB_AUTH_USER ?? 'hilma';
const webAuthUser =
  typeof webAuthUserRaw === 'string' && webAuthUserRaw.trim() ? webAuthUserRaw.trim() : 'hilma';

const webAuthPasswordRaw =
  app.node.tryGetContext('webAuthPassword') ?? process.env.WEB_AUTH_PASSWORD;
const webAuthPassword =
  typeof webAuthPasswordRaw === 'string' && webAuthPasswordRaw.trim()
    ? webAuthPasswordRaw
    : undefined;

if (webAuthPassword && webAuthUser.includes(':')) {
  throw new Error('WEB_AUTH_USER ei saa sisältää kaksoispistettä (Basic Auth -muoto user:password).');
}
if (!webAuthPassword) {
  console.warn(
    'WEB_AUTH_PASSWORD puuttuu: web-käyttöliittymän Basic Auth -porttia ei lisätä. ' +
      'Aseta WEB_AUTH_PASSWORD (tai -c webAuthPassword=...) ottaaksesi suojauksen käyttöön.',
  );
}

// Optional custom domain for the CloudFront distribution (aliases + ACM cert in us-east-1).
const webDomainNamesRaw = app.node.tryGetContext('webDomainNames') ?? process.env.WEB_DOMAIN_NAMES ?? '';
const webDomainNames = String(webDomainNamesRaw)
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);

const webCertificateArnRaw =
  app.node.tryGetContext('webCertificateArn') ?? process.env.WEB_CERTIFICATE_ARN;
const webCertificateArn =
  typeof webCertificateArnRaw === 'string' && webCertificateArnRaw.trim()
    ? webCertificateArnRaw.trim()
    : undefined;

if (webDomainNames.length > 0 && !webCertificateArn) {
  throw new Error(
    'WEB_DOMAIN_NAMES on asetettu, mutta WEB_CERTIFICATE_ARN puuttuu (ACM-sertifikaatti us-east-1-alueelta).',
  );
}

// Optional hostnames that bypass the Basic Auth gate (e.g. a public second domain).
const webAuthPublicHostsRaw =
  app.node.tryGetContext('webAuthPublicHosts') ?? process.env.WEB_AUTH_PUBLIC_HOSTS ?? '';
const webAuthPublicHosts = String(webAuthPublicHostsRaw)
  .split(',')
  .map((host) => host.trim().toLowerCase())
  .filter(Boolean);

if (!webAuthPassword && webAuthPublicHosts.length > 0) {
  console.warn(
    'WEB_AUTH_PUBLIC_HOSTS on asetettu, mutta WEB_AUTH_PASSWORD puuttuu – koko portti on pois päältä.',
  );
}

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
  webAuth: webAuthPassword ? { username: webAuthUser, password: webAuthPassword } : undefined,
  webAuthPublicHosts: webAuthPublicHosts,
  domainNames: webDomainNames,
  certificateArn: webCertificateArn,
});
