import { DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import {
  deriveCompanyIdentity,
  effectiveAwardDate,
  normalizeName,
  primaryItCategory,
  type AwardRecord,
  type CompanyRecord,
} from '@hilma/core';
import {
  RECENT_KEY,
  SUMMARY_DUE_KEY,
  decodeCursor,
  encodeCursor,
  getDocumentClient,
  sleep,
  tables,
} from './db';

export async function getCompany(companyId: string): Promise<CompanyRecord | undefined> {
  const result = await getDocumentClient().send(
    new GetCommand({ TableName: tables.companies(), Key: { companyId } }),
  );
  return result.Item as CompanyRecord | undefined;
}

export async function putCompany(company: CompanyRecord): Promise<void> {
  const enriched: CompanyRecord = {
    ...company,
    recentKey: RECENT_KEY,
    recentSort: `${company.lastWinAt ?? '0000-00-00'}#${company.companyId}`,
    summaryDueKey: company.summaryDue ? SUMMARY_DUE_KEY : undefined,
  };
  await getDocumentClient().send(
    new PutCommand({ TableName: tables.companies(), Item: enriched }),
  );
}

export async function deleteCompany(companyId: string): Promise<void> {
  await getDocumentClient().send(
    new DeleteCommand({ TableName: tables.companies(), Key: { companyId } }),
  );
}

export async function fetchAllCompanyAwards(
  companyId: string,
  maxItems = 1000,
  sinceDate?: string,
): Promise<AwardRecord[]> {
  const awards: AwardRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const remaining = maxItems - awards.length;
    const response = await getDocumentClient().send(
      new QueryCommand({
        TableName: tables.awards(),
        IndexName: 'CompanyAwards',
        KeyConditionExpression: sinceDate
          ? 'companyId = :companyId AND publishedDate >= :since'
          : 'companyId = :companyId',
        ExpressionAttributeValues: sinceDate
          ? { ':companyId': companyId, ':since': sinceDate }
          : { ':companyId': companyId },
        ScanIndexForward: false,
        Limit: Math.min(remaining, 500),
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    awards.push(...((response.Items ?? []) as AwardRecord[]));
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey && awards.length < maxItems);
  return awards;
}

export async function queryDueCompanies(limit: number): Promise<CompanyRecord[]> {
  const response = await getDocumentClient().send(
    new QueryCommand({
      TableName: tables.companies(),
      IndexName: 'CompaniesSummaryDue',
      KeyConditionExpression: 'summaryDueKey = :key',
      ExpressionAttributeValues: { ':key': SUMMARY_DUE_KEY },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return (response.Items ?? []) as CompanyRecord[];
}

export interface ListCompaniesOptions {
  limit: number;
  cursor?: string;
  q?: string;
  sort?: string;
}

export interface ListCompaniesResult {
  items: CompanyRecord[];
  nextCursor?: string | null;
  total?: number;
}

export async function listCompanies(options: ListCompaniesOptions): Promise<ListCompaniesResult> {
  const q = options.q?.trim();
  const sort = options.sort ?? 'recent';
  const client = getDocumentClient();

  if (!q && sort === 'recent') {
    const exclusiveStartKey = decodeCursor<Record<string, unknown>>(options.cursor);
    const response = await client.send(
      new QueryCommand({
        TableName: tables.companies(),
        IndexName: 'CompaniesRecent',
        KeyConditionExpression: 'recentKey = :key',
        ExpressionAttributeValues: { ':key': RECENT_KEY },
        ScanIndexForward: false,
        Limit: options.limit,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    return {
      items: (response.Items ?? []) as CompanyRecord[],
      nextCursor: response.LastEvaluatedKey ? encodeCursor(response.LastEvaluatedKey) : null,
    };
  }

  const all: CompanyRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  const maxScan = 5000;
  do {
    const response = await client.send(
      new ScanCommand({
        TableName: tables.companies(),
        ExclusiveStartKey: exclusiveStartKey,
        Limit: 500,
      }),
    );
    all.push(...((response.Items ?? []) as CompanyRecord[]));
    exclusiveStartKey = response.LastEvaluatedKey;
  } while (exclusiveStartKey && all.length < maxScan);

  let filtered = all;
  if (q) {
    const qNorm = normalizeName(q);
    filtered = all.filter((company) => {
      const haystacks = [
        company.nameSearch,
        normalizeName(company.name),
        ...(company.aliases ?? []).map((alias) => normalizeName(alias)),
        company.normalizedBusinessId?.toLowerCase(),
        normalizeName(company.normalizedBusinessId ?? ''),
        company.businessId?.toLowerCase(),
        normalizeName(company.businessId ?? ''),
      ].filter((value): value is string => !!value);
      return haystacks.some((text) => text.includes(qNorm));
    });
  }

  const sorted = [...filtered].sort((a, b) => {
    if (sort === 'wins') {
      return (
        (b.winCount12m ?? 0) - (a.winCount12m ?? 0) ||
        (b.winCount ?? 0) - (a.winCount ?? 0) ||
        a.name.localeCompare(b.name, 'fi')
      );
    }
    if (sort === 'value') {
      return (b.totalValue12mEur ?? 0) - (a.totalValue12mEur ?? 0) || a.name.localeCompare(b.name, 'fi');
    }
    return (b.lastWinAt ?? '').localeCompare(a.lastWinAt ?? '') || a.name.localeCompare(b.name, 'fi');
  });

  const offset = Math.max(0, decodeCursor<{ o?: number }>(options.cursor)?.o ?? 0);
  const page = sorted.slice(offset, offset + options.limit);
  const nextOffset = offset + page.length;
  return {
    items: page,
    nextCursor: nextOffset < sorted.length ? encodeCursor({ o: nextOffset }) : null,
    total: sorted.length,
  };
}

export interface RecomputeCompanyOptions {
  /**
   * Just-written notice id. Because CompanyAwards is a DynamoDB GSI (eventually
   * consistent), retry until the expected awards from this notice are visible.
   */
  expectedNoticeId?: string;
  expectedNoticeAwardCount?: number;
}

/**
 * Recomputes a company's aggregates from its awards and marks the summary dirty
 * when something changed. Idempotent: safe to call repeatedly.
 */
export async function recomputeCompany(
  companyId: string,
  options: RecomputeCompanyOptions = {},
): Promise<CompanyRecord | undefined> {
  let awards = await fetchAllCompanyAwards(companyId, 1000);
  if (options.expectedNoticeId !== undefined && options.expectedNoticeAwardCount !== undefined) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const visible = awards.filter((award) => award.noticeId === options.expectedNoticeId).length;
      if (visible >= options.expectedNoticeAwardCount) break;
      await sleep(250 * 2 ** attempt);
      awards = await fetchAllCompanyAwards(companyId, 1000);
    }
  }
  const existing = await getCompany(companyId);
  if (awards.length === 0) {
    if (existing) await deleteCompany(companyId);
    return undefined;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const cutoffIso = cutoff.toISOString().slice(0, 10);

  const dates = awards
    .map((award) => effectiveAwardDate(award))
    .filter((date): date is string => !!date)
    .sort();
  const firstWinAt = dates[0];
  const lastWinAt = dates[dates.length - 1];

  const last12 = awards.filter((award) => {
    const date = effectiveAwardDate(award);
    return !!date && date >= cutoffIso;
  });
  const totalValue12mEur = last12.reduce(
    (sum, award) => (award.value?.currency === 'EUR' ? sum + award.value.amount : sum),
    0,
  );

  const buyerCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  const aliasSet = new Set<string>();
  for (const award of awards) {
    if (award.buyer?.name) {
      buyerCounts.set(award.buyer.name, (buyerCounts.get(award.buyer.name) ?? 0) + 1);
    }
    const category = award.cpvCategory ?? primaryItCategory(award.cpvCodes ?? []);
    if (category) categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
    if (award.company.name) aliasSet.add(award.company.name);
  }
  for (const alias of existing?.aliases ?? []) aliasSet.add(alias);

  const latest = awards[0];
  const name =
    existing?.name ?? latest?.company.name ?? 'Tuntematon yritys';
  const businessId = latest?.company.businessId ?? existing?.businessId;
  const identity = deriveCompanyIdentity({ name, businessId, fallbackId: companyId });

  const buyersTop = Array.from(buyerCounts.entries())
    .map(([buyerName, count]) => ({ name: buyerName, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fi'))
    .slice(0, 5);
  const cpvCategories = Array.from(categoryCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .slice(0, 5);

  const changed =
    !existing ||
    existing.lastWinAt !== lastWinAt ||
    existing.winCount !== awards.length ||
    existing.winCount12m !== last12.length ||
    existing.totalValue12mEur !== totalValue12mEur;
  const summaryDue = changed ? true : (existing?.summaryDue ?? false);

  const company: CompanyRecord = {
    ...existing,
    companyId,
    name,
    businessId,
    normalizedBusinessId: identity.normalizedBusinessId ?? existing?.normalizedBusinessId,
    country: latest?.company.country ?? existing?.country,
    aliases: Array.from(aliasSet).slice(0, 8),
    nameSearch: normalizeName(name),
    firstWinAt: firstWinAt ?? existing?.firstWinAt,
    lastWinAt: lastWinAt ?? existing?.lastWinAt,
    winCount: awards.length,
    winCount12m: last12.length,
    totalValue12mEur,
    totalValue12mCurrency: 'EUR',
    cpvCategories,
    buyersTop,
    summaryDue,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
  await putCompany(company);
  return company;
}

