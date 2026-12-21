import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';

export interface HilmaWebStackProps extends StackProps {
  /** API Gateway host without scheme (xxxx.execute-api.eu-north-1.amazonaws.com). */
  apiDomain: string;
  /**
   * Optional HTTP Basic Auth gate enforced by a CloudFront Function on the SPA and
   * the /api/* proxy. When omitted, no gate is added.
   */
  webAuth?: { username: string; password: string };
  /**
   * Optional hostnames (exact or wildcard like *.example.com) that bypass the Basic Auth
   * gate, e.g. a public second domain. All other hosts stay protected.
   */
  webAuthPublicHosts?: string[];
  /** Optional custom domain names (CloudFront aliases), e.g. example.com. */
  domainNames?: string[];
  /** ACM certificate ARN in us-east-1 covering domainNames. Required when domainNames is set. */
  certificateArn?: string;
}

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

export class HilmaWebStack extends Stack {
  constructor(scope: Construct, id: string, props: HilmaWebStackProps) {
    super(scope, id, props);

    const webDist = path.resolve(CURRENT_DIR, '../../../apps/web/dist');

    const siteBucket = new s3.Bucket(this, 'WebBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // Backend exposes the host separately: stripping "https://" from a cross-stack
    // token at synth time does not work (the token is resolved by CloudFormation).
    const apiDomain = props.apiDomain;

    // Short edge cache for the public read-only API: repeated identical queries are served
    // from CloudFront and never reach API Gateway/Lambda.
    const apiCachePolicy = new cloudfront.CachePolicy(this, 'ApiCachePolicy', {
      comment: 'Short cache for Hilma Tracker public API responses',
      minTtl: Duration.seconds(30),
      defaultTtl: Duration.seconds(60),
      maxTtl: Duration.seconds(300),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    // Lightweight access gate: HTTP Basic Auth verified at the edge by a CloudFront
    // Function. The same function is attached to the SPA and /api/* behaviors, so a
    // single shared password gates both. Only a SHA-256 hash of the expected
    // Authorization header value is embedded in the function code. Hosts listed in
    // webAuthPublicHosts bypass the gate (checked against the Host header).
    const publicHosts = (props.webAuthPublicHosts ?? [])
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
    for (const host of publicHosts) {
      if (!/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) {
        throw new Error(
          `HilmaWebStack: virheellinen julkinen hosti WEB_AUTH_PUBLIC_HOSTS-listassa: ${host}`,
        );
      }
    }

    const webAuthFunction = props.webAuth
      ? new cloudfront.Function(this, 'WebAuthFunction', {
          comment: 'HTTP Basic Auth gate for Hilma Tracker (web + /api/*)',
          runtime: cloudfront.FunctionRuntime.JS_2_0,
          code: cloudfront.FunctionCode.fromInline(
            buildBasicAuthFunctionCode(props.webAuth, publicHosts),
          ),
        })
      : undefined;

    const webAuthAssociations = webAuthFunction
      ? [{ eventType: cloudfront.FunctionEventType.VIEWER_REQUEST, function: webAuthFunction }]
      : undefined;

    // Custom domain (aliases) + ACM certificate in us-east-1. Without these CloudFront
    // serves the distribution only under *.cloudfront.net with the default certificate.
    const domainNames = (props.domainNames ?? []).map((name) => name.trim()).filter(Boolean);
    if (domainNames.length > 0) {
      if (!props.certificateArn) {
        throw new Error('HilmaWebStack: domainNames vaatii certificateArn-asetuksen (ACM us-east-1).');
      }
      if (!props.certificateArn.includes(':us-east-1:')) {
        throw new Error('HilmaWebStack: CloudFront-sertifikaatin on sijaittava ACM:ssa us-east-1-alueella.');
      }
    }
    const certificate =
      domainNames.length > 0 && props.certificateArn
        ? acm.Certificate.fromCertificateArn(this, 'WebCertificate', props.certificateArn)
        : undefined;

    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultRootObject: 'index.html',
      ...(certificate
        ? {
            domainNames,
            certificate,
            sslSupportMethod: cloudfront.SSLMethod.SNI,
            minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
          }
        : {}),
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: webAuthAssociations,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.HttpOrigin(apiDomain, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          cachePolicy: apiCachePolicy,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          functionAssociations: webAuthAssociations,
        },
      },
      errorResponses: [
        {
          httpStatus: 403,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
          ttl: Duration.minutes(5),
        },
        {
          httpStatus: 404,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
          ttl: Duration.minutes(5),
        },
      ],
    });

    new s3deploy.BucketDeployment(this, 'DeployWeb', {
      sources: [s3deploy.Source.asset(webDist)],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ['/*'],
      memoryLimit: 256,
    });

    new CfnOutput(this, 'WebUrl', {
      value: `https://${distribution.distributionDomainName}`,
      description: 'Hilma Tracker web app URL',
    });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
  }
}

/**
 * Builds the CloudFront Function (JS 2.0) that enforces HTTP Basic Auth at the edge.
 * The expected SHA-256 hash is computed at synth time, so the plaintext password never
 * ends up in the function code or the CloudFormation template.
 */
function buildBasicAuthFunctionCode(
  auth: { username: string; password: string },
  publicHosts: string[],
): string {
  const encoded = Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64');
  const expectedHash = createHash('sha256').update(`Basic ${encoded}`).digest('hex');
  const publicHostsJson = JSON.stringify(publicHosts);
  return `var crypto = require('crypto');
var EXPECTED_HASH = '${expectedHash}';
var PUBLIC_HOSTS = ${publicHostsJson};

function isPublicHost(host) {
  for (var i = 0; i < PUBLIC_HOSTS.length; i += 1) {
    var entry = PUBLIC_HOSTS[i];
    if (entry === host) return true;
    if (entry.indexOf('*.') === 0) {
      var suffix = entry.slice(1);
      if (host.length > suffix.length && host.slice(-suffix.length) === suffix) return true;
    }
  }
  return false;
}

function constantTimeEquals(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function unauthorized() {
  return {
    statusCode: 401,
    statusDescription: 'Unauthorized',
    headers: {
      'www-authenticate': { value: 'Basic realm="Hankinta Tracker", charset="UTF-8"' },
      'cache-control': { value: 'no-store' },
      'content-type': { value: 'text/html; charset=utf-8' },
    },
    body: '<!doctype html><html lang="fi"><head><meta charset="utf-8"><title>Kirjautuminen vaaditaan</title></head><body><h1>Kirjautuminen vaaditaan</h1><p>Anna käyttäjätunnus ja salasana jatkaaksesi.</p></body></html>',
  };
}

function handler(event) {
  var headers = event.request.headers;
  var hostHeader = headers.host || headers.Host;
  var host = hostHeader && hostHeader.value ? hostHeader.value.toLowerCase().split(':')[0] : '';
  if (isPublicHost(host)) {
    return event.request;
  }
  var authorization = headers.authorization || headers.Authorization;
  if (!authorization || !authorization.value) {
    return unauthorized();
  }
  var digest = crypto.createHash('sha256').update(authorization.value).digest('hex');
  if (!constantTimeEquals(digest, EXPECTED_HASH)) {
    return unauthorized();
  }
  return event.request;
}
`;
}
