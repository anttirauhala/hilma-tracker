import {
  BatchGetCommand,
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  type BatchWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { AwardRecord, NoticeRecord, SyncStateRecord } from '@hilma/core';
import { FEED_KEY, getDocumentClient, sleep, tables } from './db';

type DocumentWriteRequest = NonNullable<BatchWriteCommandInput['RequestItems']>[string][number];

export async function getNotice(noticeId: string): Promise<NoticeRecord | undefined> {
  const result = await getDocumentClient().send(
    new GetCommand({ TableName: tables.notices(), Key: { noticeId } }),
  );
  return result.Item as NoticeRecord | undefined;
}

export async function putNotice(notice: NoticeRecord): Promise<void> {
  await getDocumentClient().send(
    new PutCommand({ TableName: tables.notices(), Item: notice }),
  );
}

export async function batchGetNotices(noticeIds: string[]): Promise<Map<string, NoticeRecord>> {
  const result = new Map<string, NoticeRecord>();
  const unique = Array.from(new Set(noticeIds));
  for (let i = 0; i < unique.length; i += 100) {
    let keys: { noticeId: string }[] = unique.slice(i, i + 100).map((noticeId) => ({ noticeId }));
    let attempts = 0;
    while (keys.length > 0 && attempts < 5) {
      const response = await getDocumentClient().send(
        new BatchGetCommand({
          RequestItems: { [tables.notices()]: { Keys: keys } },
        }),
      );
      for (const item of response.Responses?.[tables.notices()] ?? []) {
        const record = item as NoticeRecord;
        result.set(record.noticeId, record);
      }
      const unprocessed = response.UnprocessedKeys?.[tables.notices()]?.Keys as
        | { noticeId: string }[]
        | undefined;
      keys = unprocessed ?? [];
      attempts += 1;
    }
  }
  return result;
}

function enrichAward(award: AwardRecord): AwardRecord {
  const publishedDate = award.publishedDate ?? award.publicationDate ?? award.awardDate ?? '1970-01-01';
  return {
    ...award,
    publishedDate,
    feedKey: FEED_KEY,
    feedSort: `${publishedDate}#${award.noticeId}#${award.awardKey}`,
  };
}

async function executeBatchWrite(tableName: string, requests: DocumentWriteRequest[]): Promise<void> {
  let pending = requests;
  for (let attempt = 0; attempt < 5 && pending.length > 0; attempt += 1) {
    const response = await getDocumentClient().send(
      new BatchWriteCommand({ RequestItems: { [tableName]: pending } }),
    );
    pending = (response.UnprocessedItems?.[tableName] as DocumentWriteRequest[] | undefined) ?? [];
    if (pending.length > 0) await sleep(200 * 2 ** attempt);
  }
  if (pending.length > 0) {
    throw new Error(`DynamoDB BatchWrite ei saanut kirjoitettua ${pending.length} riviä tauluun ${tableName}.`);
  }
}

export async function putAwards(awards: AwardRecord[]): Promise<AwardRecord[]> {
  const enriched = awards.map(enrichAward);
  for (let i = 0; i < enriched.length; i += 25) {
    const chunk = enriched.slice(i, i + 25);
    const requests = chunk.map((item) => ({
      PutRequest: { Item: { ...item } },
    })) as DocumentWriteRequest[];
    await executeBatchWrite(tables.awards(), requests);
  }
  return enriched;
}

async function queryAllAwardsForNotice(noticeId: string): Promise<AwardRecord[]> {
  const items: AwardRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await getDocumentClient().send(
      new QueryCommand({
        TableName: tables.awards(),
        KeyConditionExpression: 'noticeId = :noticeId',
        ExpressionAttributeValues: { ':noticeId': noticeId },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...((response.Items ?? []) as AwardRecord[]));
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

export interface ReplaceNoticeAwardsResult {
  previousCompanyIds: string[];
  currentCompanyIds: string[];
  affectedCompanyIds: string[];
}

/**
 * Replaces all awards of a notice idempotently: upserts current awards and
 * removes award rows that are no longer present (e.g. after a corrigendum).
 */
export async function replaceNoticeAwards(
  noticeId: string,
  awards: AwardRecord[],
): Promise<ReplaceNoticeAwardsResult> {
  const existing = await queryAllAwardsForNotice(noticeId);
  const newKeys = new Set(awards.map((award) => award.awardKey));
  const obsolete = existing.filter((award) => !newKeys.has(award.awardKey));

  await putAwards(awards);
  if (obsolete.length > 0) {
    const deletes = obsolete.map((award) => ({
      DeleteRequest: { Key: { noticeId: award.noticeId, awardKey: award.awardKey } },
    })) as DocumentWriteRequest[];
    for (let i = 0; i < deletes.length; i += 25) {
      await executeBatchWrite(tables.awards(), deletes.slice(i, i + 25));
    }
  }

  const previousCompanyIds = Array.from(new Set(existing.map((award) => award.companyId)));
  const currentCompanyIds = Array.from(new Set(awards.map((award) => award.companyId)));
  return {
    previousCompanyIds,
    currentCompanyIds,
    affectedCompanyIds: Array.from(new Set([...previousCompanyIds, ...currentCompanyIds])),
  };
}

export async function queryCompanyAwards(
  companyId: string,
  options: { limit?: number; sinceDate?: string } = {},
): Promise<AwardRecord[]> {
  const response = await getDocumentClient().send(
    new QueryCommand({
      TableName: tables.awards(),
      IndexName: 'CompanyAwards',
      KeyConditionExpression: options.sinceDate
        ? 'companyId = :companyId AND publishedDate >= :since'
        : 'companyId = :companyId',
      ExpressionAttributeValues: options.sinceDate
        ? { ':companyId': companyId, ':since': options.sinceDate }
        : { ':companyId': companyId },
      ScanIndexForward: false,
      Limit: options.limit,
    }),
  );
  return (response.Items ?? []) as AwardRecord[];
}

export interface FeedQueryOptions {
  limit: number;
  exclusiveStartKey?: Record<string, unknown>;
  from?: string;
  to?: string;
}

export async function queryFeedAwards(
  options: FeedQueryOptions,
): Promise<{ items: AwardRecord[]; lastKey?: Record<string, unknown> }> {
  const conditions = ['feedKey = :feedKey'];
  const values: Record<string, unknown> = { ':feedKey': FEED_KEY };
  if (options.from && options.to) {
    conditions.push('feedSort BETWEEN :from AND :to');
    values[':from'] = `${options.from}#`;
    values[':to'] = `${options.to}#\uffff`;
  } else if (options.from) {
    conditions.push('feedSort >= :from');
    values[':from'] = `${options.from}#`;
  } else if (options.to) {
    conditions.push('feedSort <= :to');
    values[':to'] = `${options.to}#\uffff`;
  }

  const response = await getDocumentClient().send(
    new QueryCommand({
      TableName: tables.awards(),
      IndexName: 'AwardsFeed',
      KeyConditionExpression: conditions.join(' AND '),
      ExpressionAttributeValues: values,
      ScanIndexForward: false,
      Limit: options.limit,
      ExclusiveStartKey: options.exclusiveStartKey,
    }),
  );
  return {
    items: (response.Items ?? []) as AwardRecord[],
    lastKey: response.LastEvaluatedKey,
  };
}

export interface FetchFeedAwardsOptions {
  from?: string;
  to?: string;
  maxItems?: number;
}

/**
 * Fetches feed awards for a date range by paging through the AwardsFeed GSI.
 * Used by the dashboard endpoint, which aggregates up to 12 months of awards.
 */
export async function fetchFeedAwards(options: FetchFeedAwardsOptions = {}): Promise<AwardRecord[]> {
  const maxItems = options.maxItems ?? 10_000;
  const items: AwardRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const remaining = maxItems - items.length;
    const page = await queryFeedAwards({
      from: options.from,
      to: options.to,
      limit: Math.min(remaining, 500),
      exclusiveStartKey,
    });
    items.push(...page.items);
    exclusiveStartKey = page.lastKey;
  } while (exclusiveStartKey && items.length < maxItems);
  return items;
}

export async function getSyncState(): Promise<SyncStateRecord | undefined> {
  const result = await getDocumentClient().send(
    new GetCommand({ TableName: tables.syncState(), Key: { key: 'sync' } }),
  );
  return result.Item as SyncStateRecord | undefined;
}

export async function putSyncState(state: SyncStateRecord): Promise<void> {
  await getDocumentClient().send(
    new PutCommand({ TableName: tables.syncState(), Item: { ...state, key: 'sync' } }),
  );
}

