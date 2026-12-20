import { readFile } from 'node:fs/promises';
import { DynamoDBClient, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { normalizeName, stripLegalForm } from '@hilma/core';
import { getDocumentClient } from '../../../apps/backend/src/shared/db';
import type { CollectorCompany, CompanySort } from './types';

export interface LoadCompaniesOptions {
  /** DynamoDB table name. Defaults to COMPANIES_TABLE or auto-discovery via ListTables. */
  table?: string;
  /** Optional local JSON file instead of DynamoDB (array or { items } / { companies }). */
  file?: string;
}

const NAME_STOPWORDS = new Set([
  'group',
  'holding',
  'finland',
  'suomi',
  'nordic',
  'international',
  'solutions',
  'services',
  'technology',
  'technologies',
  'software',
  'systems',
  'consulting',
  'company',
  'limited',
  'corp',
  'corporation',
  'the',
  'and',
  'for',
  'with',
]);

function optionalString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === 'number') return String(value);
  return undefined;
}

function optionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function normalizeCompany(item: Record<string, unknown>): CollectorCompany | undefined {
  const companyId = optionalString(item.companyId);
  if (!companyId) return undefined;
  const name = optionalString(item.name) ?? companyId;
  const aliases = Array.isArray(item.aliases)
    ? item.aliases.map(optionalString).filter((value): value is string => !!value)
    : undefined;
  return {
    companyId,
    name,
    businessId: optionalString(item.businessId),
    normalizedBusinessId: optionalString(item.normalizedBusinessId),
    aliases: aliases && aliases.length > 0 ? aliases : undefined,
    winCount: optionalNumber(item.winCount),
    winCount12m: optionalNumber(item.winCount12m),
    totalValue12mEur: optionalNumber(item.totalValue12mEur),
    lastWinAt: optionalString(item.lastWinAt),
  };
}

async function discoverCompaniesTable(): Promise<string> {
  const client = new DynamoDBClient({});
  const candidates: string[] = [];
  let exclusiveStartTableName: string | undefined;
  do {
    const response = await client.send(
      new ListTablesCommand({ ExclusiveStartTableName: exclusiveStartTableName }),
    );
    for (const name of response.TableNames ?? []) {
      if (/CompaniesTable/i.test(name)) candidates.push(name);
    }
    exclusiveStartTableName = response.LastEvaluatedTableName;
  } while (exclusiveStartTableName);
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0) {
    throw new Error(
      'Companies-taulu ei ole tiedossa. Aseta COMPANIES_TABLE-ympäristömuuttuja tai anna -table:taulun-nimi.',
    );
  }
  throw new Error(
    `Löytyi useita Companies-tauluksi sopivia tauluja: ${candidates.join(', ')}. Anna -table:taulun-nimi.`,
  );
}

async function loadFromTable(tableName: string): Promise<CollectorCompany[]> {
  const client = getDocumentClient();
  const companies: CollectorCompany[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const response = await client.send(
      new ScanCommand({
        TableName: tableName,
        ProjectionExpression:
          'companyId, #name, businessId, normalizedBusinessId, aliases, winCount, winCount12m, totalValue12mEur, lastWinAt',
        ExpressionAttributeNames: { '#name': 'name' },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of response.Items ?? []) {
      const company = normalizeCompany(item as Record<string, unknown>);
      if (company) companies.push(company);
    }
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return companies;
}

async function loadFromFile(filePath: string): Promise<CollectorCompany[]> {
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  const record = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(record.items)
      ? record.items
      : Array.isArray(record.companies)
        ? record.companies
        : [];
  return list
    .map((item) => normalizeCompany(item as Record<string, unknown>))
    .filter((company): company is CollectorCompany => !!company);
}

export async function loadCompanies(options: LoadCompaniesOptions = {}): Promise<{
  companies: CollectorCompany[];
  source: string;
}> {
  if (options.file) {
    const companies = await loadFromFile(options.file);
    return { companies, source: `tiedosto ${options.file}` };
  }
  const tableName = options.table ?? process.env.COMPANIES_TABLE ?? (await discoverCompaniesTable());
  const companies = await loadFromTable(tableName);
  return { companies, source: `DynamoDB-taulu ${tableName}` };
}

export function sortCompanies(companies: CollectorCompany[], sort: CompanySort): CollectorCompany[] {
  const byName = (a: CollectorCompany, b: CollectorCompany): number =>
    a.name.localeCompare(b.name, 'fi') || a.companyId.localeCompare(b.companyId);
  const sorted = [...companies];
  switch (sort) {
    case 'recent':
      sorted.sort((a, b) => (b.lastWinAt ?? '').localeCompare(a.lastWinAt ?? '') || byName(a, b));
      break;
    case 'wins':
      sorted.sort((a, b) => (b.winCount ?? 0) - (a.winCount ?? 0) || byName(a, b));
      break;
    case 'value':
      sorted.sort((a, b) => (b.totalValue12mEur ?? 0) - (a.totalValue12mEur ?? 0) || byName(a, b));
      break;
    case 'name':
    default:
      sorted.sort(byName);
      break;
  }
  return sorted;
}

export function significantNameTokens(name: string): string[] {
  const normalized = normalizeName(name);
  const stripped = stripLegalForm(normalized);
  const tokens = stripped
    .split(' ')
    .filter((token) => token.length >= 3 && !NAME_STOPWORDS.has(token));
  return Array.from(new Set(tokens));
}

export function textMatchesCompanyName(text: string, tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const haystack = normalizeName(text);
  return tokens.some((token) => haystack.includes(token));
}
