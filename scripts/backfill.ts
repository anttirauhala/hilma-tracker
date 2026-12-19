import 'dotenv/config';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

/**
 * Backfill history by invoking the deployed sync Lambda once per monthly window.
 * The sync Lambda enqueues new IT award notices to SQS and the worker processes them.
 *
 * Usage:
 *   npm run backfill -- --days 365
 *   npm run backfill -- --from 2025-01-01
 *   HILMA_SYNC_FUNCTION=hilma-tracker-sync npm run backfill -- --from=2025-06-01 --to=2025-07-01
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
  const functionName = args.function ?? process.env.HILMA_SYNC_FUNCTION ?? 'hilma-tracker-sync';
  const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'eu-north-1';
  const now = new Date();

  let start: Date;
  if (args.from) {
    start = new Date(`${args.from}T00:00:00Z`);
  } else {
    const days = args.days ? Number(args.days) : 365;
    start = new Date(now.getTime() - days * 86_400_000);
  }
  if (Number.isNaN(start.getTime())) throw new Error('Virheellinen --from tai --days.');

  const hardEnd = args.to ? new Date(`${args.to}T00:00:00Z`) : now;
  if (Number.isNaN(hardEnd.getTime())) throw new Error('Virheellinen --to.');
  if (start >= hardEnd) throw new Error('Alkupäivä on loppupäivän jälkeen.');

  const windows: { from: Date; to: Date }[] = [];
  let cursor = start;
  while (cursor < hardEnd) {
    const next = new Date(cursor);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const end = next > hardEnd ? hardEnd : next;
    windows.push({ from: new Date(cursor), to: end });
    cursor = next;
  }

  console.log(
    `Backfill ${functionName}: ${windows.length} kuukausi-ikkunaa (${start.toISOString().slice(0, 10)} → ${hardEnd.toISOString().slice(0, 10)})`,
  );

  const lambda = new LambdaClient({ region });
  let failed = false;

  for (const window of windows) {
    const payload = { from: window.from.toISOString(), to: window.to.toISOString() };
    process.stdout.write(`${payload.from.slice(0, 10)} → ${payload.to.slice(0, 10)} ... `);
    try {
      const response = await lambda.send(
        new InvokeCommand({
          FunctionName: functionName,
          InvocationType: 'RequestResponse',
          Payload: new TextEncoder().encode(JSON.stringify(payload)),
        }),
      );
      const body = decodePayload(response.Payload);
      if (response.FunctionError) {
        console.log('VIRHE', JSON.stringify(body).slice(0, 500));
        failed = true;
        break;
      }
      console.log(
        `valmis: scanned=${body.scanned ?? '?'}, itMatched=${body.itMatched ?? '?'}, enqueued=${body.enqueued ?? '?'}, pages=${body.pages ?? '?'}`,
      );
    } catch (error) {
      console.log('VIRHE', error instanceof Error ? error.message : String(error));
      failed = true;
      break;
    }
  }

  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error('Backfill epäonnistui:', error);
  process.exit(1);
});
