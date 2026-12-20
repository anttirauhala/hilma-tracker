import 'dotenv/config';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

/**
 * Backfills currently open IT procurement notices.
 * "12 kk" means the notice publication date (datePublished, when the competition
 * was opened) within the last 12 months; only notices whose deadline is still
 * in the future are stored. Closed and cancelled notices are never stored.
 *
 * Usage:
 *   npm run backfill:open
 *   npm run backfill:open -- --days 365
 *   HILMA_OPEN_SYNC_FUNCTION=hilma-tracker-open-sync npm run backfill:open
 */

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) {
      args[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
      args[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      args[arg.slice(2)] = 'true';
    }
  }
  return args;
}

function decodePayload(payload: Uint8Array | undefined): Record<string, unknown> {
  if (!payload || payload.length === 0) return {};
  try {
    return JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const functionName = args.function ?? process.env.HILMA_OPEN_SYNC_FUNCTION ?? 'hilma-tracker-open-sync';
  const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'eu-north-1';
  const days = args.days ? Number(args.days) : 365;
  if (!Number.isFinite(days) || days <= 0) throw new Error('Virheellinen --days.');
  const prune = args['no-prune'] !== 'true';

  const payload = { lookbackDays: days, prune };
  console.log(
    `Backfill ${functionName}: avoimet IT-kilpailutukset, julkaistu viimeisten ${days} päivän aikana (prune=${prune})`,
  );

  const lambda = new LambdaClient({ region });
  const response = await lambda.send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: 'RequestResponse',
      Payload: new TextEncoder().encode(JSON.stringify(payload)),
    }),
  );
  const body = decodePayload(response.Payload);
  if (response.FunctionError) {
    console.error('VIRHE', JSON.stringify(body).slice(0, 1000));
    process.exitCode = 1;
    return;
  }
  console.log(
    `Valmis: scanned=${body.scanned ?? '?'}, itMatched=${body.itMatched ?? '?'}, stored=${body.stored ?? '?'}, removed=${body.removed ?? '?'}, pages=${body.pages ?? '?'}, nativeCpvFilter=${body.nativeCpvFilter ?? '?'}`,
  );
}

main().catch((error) => {
  console.error('Backfill epäonnistui:', error);
  process.exit(1);
});
