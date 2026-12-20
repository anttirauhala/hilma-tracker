import {
  BatchWriteCommand,
  QueryCommand,
  ScanCommand,
  type BatchWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { OPEN_NOTICE_FEED_KEY, type OpenNoticeRecord } from '@hilma/core';
import { getDocumentClient, sleep, tables } from './db';

type DocumentWriteRequest = NonNullable<BatchWriteCommandInput['RequestItems']>[string][number];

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

export async function putOpenNotices(notices: OpenNoticeRecord[]): Promise<void> {
  for (let i = 0; i < notices.length; i += 25) {
    const chunk = notices.slice(i, i + 25);
    const requests = chunk.map((item) => ({
      PutRequest: { Item: { ...item } },
    })) as DocumentWriteRequest[];
    await executeBatchWrite(tables.openNotices(), requests);
  }
}

export async function deleteOpenNotices(noticeIds: string[]): Promise<void> {
  for (let i = 0; i < noticeIds.length; i += 25) {
    const chunk = noticeIds.slice(i, i + 25);
    const requests = chunk.map((noticeId) => ({
      DeleteRequest: { Key: { noticeId } },
    })) as DocumentWriteRequest[];
    await executeBatchWrite(tables.openNotices(), requests);
  }
}

/** Deletes stored open notices that are no longer in the current active set. */
export async function pruneOpenNotices(keepNoticeIds: Set<string>): Promise<number> {
  const existingIds: string[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await getDocumentClient().send(
      new ScanCommand({
        TableName: tables.openNotices(),
        ProjectionExpression: 'noticeId',
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of response.Items ?? []) {
      if (typeof item.noticeId === 'string') existingIds.push(item.noticeId);
    }
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey);

  const obsolete = existingIds.filter((noticeId) => !keepNoticeIds.has(noticeId));
  if (obsolete.length > 0) await deleteOpenNotices(obsolete);
  return obsolete.length;
}

export interface OpenNoticesQueryOptions {
  limit: number;
  exclusiveStartKey?: Record<string, unknown>;
}

export async function queryOpenNotices(
  options: OpenNoticesQueryOptions,
): Promise<{ items: OpenNoticeRecord[]; lastKey?: Record<string, unknown> }> {
  const response = await getDocumentClient().send(
    new QueryCommand({
      TableName: tables.openNotices(),
      IndexName: 'OpenNoticesFeed',
      KeyConditionExpression: 'feedKey = :feedKey',
      ExpressionAttributeValues: { ':feedKey': OPEN_NOTICE_FEED_KEY },
      ScanIndexForward: true,
      Limit: options.limit,
      ExclusiveStartKey: options.exclusiveStartKey,
    }),
  );
  return {
    items: (response.Items ?? []) as OpenNoticeRecord[],
    lastKey: response.LastEvaluatedKey,
  };
}

/** Fetches all stored open notices (used by the public API for in-memory filtering). */
export async function fetchOpenNotices(options: { maxItems?: number } = {}): Promise<OpenNoticeRecord[]> {
  const maxItems = options.maxItems ?? 10_000;
  const items: OpenNoticeRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const remaining = maxItems - items.length;
    const page = await queryOpenNotices({
      limit: Math.min(remaining, 500),
      exclusiveStartKey,
    });
    items.push(...page.items);
    exclusiveStartKey = page.lastKey;
  } while (exclusiveStartKey && items.length < maxItems);
  return items;
}
