import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { requireEnv } from './env';

let documentClient: DynamoDBDocumentClient | undefined;

export function getDocumentClient(): DynamoDBDocumentClient {
  if (!documentClient) {
    const base = new DynamoDBClient({});
    documentClient = DynamoDBDocumentClient.from(base, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return documentClient;
}

export const tables = {
  notices: () => requireEnv('NOTICES_TABLE'),
  awards: () => requireEnv('AWARDS_TABLE'),
  companies: () => requireEnv('COMPANIES_TABLE'),
  openNotices: () => requireEnv('OPEN_NOTICES_TABLE'),
  syncState: () => requireEnv('SYNC_STATE_TABLE'),
};

export const FEED_KEY = 'all';
export const RECENT_KEY = 'all';
export const SUMMARY_DUE_KEY = 'DUE';

export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor<T>(cursor: string | undefined): T | undefined {
  if (!cursor) return undefined;
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as T;
  } catch {
    return undefined;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
