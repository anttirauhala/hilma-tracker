import 'dotenv/config';
import {
  BatchWriteCommand,
  ScanCommand,
  type BatchWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { isPrimaryItCpv, type AwardRecord } from '@hilma/core';
import { recomputeCompany } from '../apps/backend/src/shared/companies-repo';
import { getDocumentClient, sleep, tables } from '../apps/backend/src/shared/db';
import { getNotice, putNotice } from '../apps/backend/src/shared/notices-repo';

type DocumentWriteRequest = NonNullable<BatchWriteCommandInput['RequestItems']>[string][number];
type ScannedAward = Pick<AwardRecord, 'noticeId' | 'awardKey' | 'companyId' | 'cpvCodes'>;

async function batchDelete(requests: DocumentWriteRequest[]): Promise<void> {
  let pending = requests;
  for (let attempt = 0; attempt < 5 && pending.length > 0; attempt += 1) {
    const response = await getDocumentClient().send(
      new BatchWriteCommand({ RequestItems: { [tables.awards()]: pending } }),
    );
    pending = (response.UnprocessedItems?.[tables.awards()] as DocumentWriteRequest[] | undefined) ?? [];
    if (pending.length > 0) await sleep(200 * 2 ** attempt);
  }
  if (pending.length > 0) {
    throw new Error(`BatchWrite ei saanut poistettua ${pending.length} award-riviä.`);
  }
}

/**
 * Applies the primary-CPV-only IT filter to existing data:
 * removes award rows whose primary CPV (MainCommodityClassification, stored as
 * cpvCodes[0]) is not in the IT watchlist, marks fully removed notices as skipped
 * and recomputes affected companies.
 *
 * Usage:
 *   NOTICES_TABLE=... AWARDS_TABLE=... COMPANIES_TABLE=... SYNC_STATE_TABLE=... \
 *     AWS_PROFILE=t360 npm run apply-primary-cpv-filter
 *   ... -- --dry-run   (only reports what would be removed)
 */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const client = getDocumentClient();
  const noticeTotals = new Map<string, number>();
  const noticeRemoved = new Map<string, number>();
  const affectedCompanyIds = new Set<string>();
  const toDelete: DocumentWriteRequest[] = [];
  let totalAwards = 0;

  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await client.send(
      new ScanCommand({
        TableName: tables.awards(),
        ProjectionExpression: 'noticeId, awardKey, companyId, cpvCodes',
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of response.Items ?? []) {
      totalAwards += 1;
      const award = item as ScannedAward;
      noticeTotals.set(award.noticeId, (noticeTotals.get(award.noticeId) ?? 0) + 1);
      const primaryCpv = award.cpvCodes?.[0];
      if (isPrimaryItCpv(primaryCpv)) continue;
      noticeRemoved.set(award.noticeId, (noticeRemoved.get(award.noticeId) ?? 0) + 1);
      if (award.companyId) affectedCompanyIds.add(award.companyId);
      toDelete.push({
        DeleteRequest: { Key: { noticeId: award.noticeId, awardKey: award.awardKey } },
      });
    }
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey);

  const fullyRemovedNotices = Array.from(noticeRemoved.entries())
    .filter(([noticeId, removed]) => removed === (noticeTotals.get(noticeId) ?? 0))
    .map(([noticeId]) => noticeId);

  console.log(
    `Award-rivejä ${totalAwards}, poistettavia ${toDelete.length} (${noticeRemoved.size} ilmoituksesta), ` +
      `täysin poistuvia ilmoituksia ${fullyRemovedNotices.length}, vaikutettuja yrityksiä ${affectedCompanyIds.size}.` +
      (dryRun ? ' (dry-run)' : ''),
  );
  if (dryRun) return;

  for (let i = 0; i < toDelete.length; i += 25) {
    await batchDelete(toDelete.slice(i, i + 25));
  }
  console.log(`Poistettu ${toDelete.length} award-riviä.`);

  const nowIso = new Date().toISOString();
  let noticesUpdated = 0;
  for (const noticeId of fullyRemovedNotices) {
    const notice = await getNotice(noticeId);
    if (!notice) continue;
    await putNotice({
      ...notice,
      status: 'skipped',
      skipReason: 'not-primary-it-cpv',
      awardCount: 0,
      companyIds: [],
      updatedAt: nowIso,
    });
    noticesUpdated += 1;
  }
  console.log(`Merkitty skipped-tilaan ${noticesUpdated} ilmoitusta.`);

  // Let the GSI deletions propagate before recomputing aggregates.
  await sleep(4000);
  let updated = 0;
  let deleted = 0;
  for (const companyId of affectedCompanyIds) {
    const result = await recomputeCompany(companyId);
    if (result) updated += 1;
    else deleted += 1;
  }
  console.log(`Yrityksiä päivitetty ${updated}, poistettu ${deleted}.`);
}

main().catch((error) => {
  console.error('Pää-CPV-suodatuksen soveltaminen epäonnistui:', error);
  process.exit(1);
});