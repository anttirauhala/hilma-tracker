import 'dotenv/config';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { getDocumentClient, tables } from '../apps/backend/src/shared/db';
import { recomputeCompany } from '../apps/backend/src/shared/companies-repo';

/**
 * Recomputes all company aggregates from the Awards table.
 * Useful after a backfill or to repair missing/stale Companies records.
 *
 * Usage (env vars from the deployed stack are required):
 *   NOTICES_TABLE=... AWARDS_TABLE=... COMPANIES_TABLE=... SYNC_STATE_TABLE=... \
 *     AWS_PROFILE=t360 npm run recompute-companies
 */
async function main(): Promise<void> {
  const client = getDocumentClient();
  const companyIds = new Set<string>();
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await client.send(
      new ScanCommand({
        TableName: tables.awards(),
        ProjectionExpression: 'companyId',
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of response.Items ?? []) {
      if (item.companyId) companyIds.add(String(item.companyId));
    }
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey);

  console.log(`Löytyi ${companyIds.size} yritystä award-taulusta.`);
  let updated = 0;
  for (const companyId of companyIds) {
    const result = await recomputeCompany(companyId);
    if (result) updated += 1;
  }
  console.log(`Valmis: ${updated}/${companyIds.size} yrityksen aggregaatit päivitetty.`);
}

main().catch((error) => {
  console.error('Uudelleenlaskenta epäonnistui:', error);
  process.exit(1);
});