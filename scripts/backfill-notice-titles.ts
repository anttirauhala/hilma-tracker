import 'dotenv/config';
import { gunzipSync } from 'node:zlib';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  BatchWriteCommand,
  ScanCommand,
  type BatchWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { parseEFormsNotice, type AwardRecord, type NoticeRecord } from '@hilma/core';
import { getDocumentClient, sleep, tables } from '../apps/backend/src/shared/db';
import { requireEnv } from '../apps/backend/src/shared/env';

type DocumentWriteRequest = NonNullable<BatchWriteCommandInput['RequestItems']>[string][number];

async function batchWrite(tableName: string, requests: DocumentWriteRequest[]): Promise<void> {
  let pending = requests;
  for (let attempt = 0; attempt < 5 && pending.length > 0; attempt += 1) {
    const response = await getDocumentClient().send(
      new BatchWriteCommand({ RequestItems: { [tableName]: pending } }),
    );
    pending = (response.UnprocessedItems?.[tableName] as DocumentWriteRequest[] | undefined) ?? [];
    if (pending.length > 0) await sleep(200 * 2 ** attempt);
  }
  if (pending.length > 0) {
    throw new Error(`BatchWrite ei saanut kirjoitettua ${pending.length} riviä tauluun ${tableName}.`);
  }
}

async function scanAll<T>(tableName: string): Promise<T[]> {
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await getDocumentClient().send(
      new ScanCommand({ TableName: tableName, ExclusiveStartKey: exclusiveStartKey }),
    );
    items.push(...((response.Items ?? []) as T[]));
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (next < items.length) {
      const current = next;
      next += 1;
      results[current] = await fn(items[current]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Backfills notice-level titles for existing Notices/Awards rows by reading the
 * archived raw eForms XML from S3 (the notice title lives in the root
 * ProcurementProject/Name element).
 *
 * Usage:
 *   NOTICES_TABLE=... AWARDS_TABLE=... COMPANIES_TABLE=... SYNC_STATE_TABLE=... \
 *     RAW_BUCKET=... AWS_PROFILE=t360 npm run backfill-notice-titles
 */
async function main(): Promise<void> {
  const bucket = requireEnv('RAW_BUCKET');
  const s3 = new S3Client({});
  const notices = await scanAll<NoticeRecord>(tables.notices());
  const candidates = notices.filter((notice) => !!notice.rawS3Key);
  console.log(`Ilmoituksia ${notices.length}, raaka-XML löytyy ${candidates.length}:lta.`);

  const titleByNotice = new Map<string, string>();
  let failed = 0;
  await mapWithConcurrency(candidates, 8, async (notice) => {
    try {
      const response = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: notice.rawS3Key }),
      );
      const raw = Buffer.from(await response.Body!.transformToByteArray());
      let xml: string;
      try {
        xml = gunzipSync(raw).toString('utf8');
      } catch {
        xml = raw.toString('utf8');
      }
      const parsed = parseEFormsNotice(xml, { noticeId: notice.noticeId });
      if (parsed.title) titleByNotice.set(notice.noticeId, parsed.title);
    } catch (error) {
      failed += 1;
      if (failed <= 5) {
        console.warn(
          `Otsikon haku epäonnistui (${notice.noticeId}):`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  });
  console.log(`Otsikot haettu ${titleByNotice.size}/${candidates.length} ilmoitukselle (virheitä ${failed}).`);

  const noticeWrites: DocumentWriteRequest[] = [];
  let noticesUpdated = 0;
  for (const notice of notices) {
    const title = titleByNotice.get(notice.noticeId);
    if (!title || notice.titleFi === title) continue;
    noticeWrites.push({ PutRequest: { Item: { ...notice, titleFi: title } } });
    noticesUpdated += 1;
  }
  for (let i = 0; i < noticeWrites.length; i += 25) {
    await batchWrite(tables.notices(), noticeWrites.slice(i, i + 25));
  }
  console.log(`Päivitetty ${noticesUpdated} notice-riviä.`);

  const awards = await scanAll<AwardRecord>(tables.awards());
  const awardWrites: DocumentWriteRequest[] = [];
  let awardsUpdated = 0;
  for (const award of awards) {
    const title = titleByNotice.get(award.noticeId);
    if (!title || award.noticeTitle === title) continue;
    awardWrites.push({ PutRequest: { Item: { ...award, noticeTitle: title } } });
    awardsUpdated += 1;
  }
  for (let i = 0; i < awardWrites.length; i += 25) {
    await batchWrite(tables.awards(), awardWrites.slice(i, i + 25));
  }
  console.log(`Päivitetty ${awardsUpdated} award-riviä (yhteensä ${awards.length}).`);
}

main().catch((error) => {
  console.error('Otsikoiden backfill epäonnistui:', error);
  process.exit(1);
});