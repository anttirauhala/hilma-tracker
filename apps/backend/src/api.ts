import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import {
  IT_CATEGORIES,
  WATCHLIST,
  buildDashboard,
  dashboardWindowStart,
  filterOpenNotices,
  itCategoryById,
  type AwardRecord,
  type AwardsResponse,
  type CompaniesResponse,
  type CompanyDetailResponse,
  type CompanySummary,
  type DashboardResponse,
  type MetaResponse,
  type OpenNoticeRecord,
  type OpenNoticeSort,
  type OpenNoticesResponse,
} from '@hilma/core';
import { getCompany, listCompanies } from './shared/companies-repo';
import { decodeCursor, encodeCursor } from './shared/db';
import { stringEnv } from './shared/env';
import { clampInt, jsonResponse } from './shared/http';
import {
  fetchFeedAwards,
  getSyncState,
  queryCompanyAwards,
  queryFeedAwards,
} from './shared/notices-repo';
import { fetchOpenNotices } from './shared/open-notices-repo';

type Query = Record<string, string | undefined>;

const CACHE_HEADERS = { 'Cache-Control': 'public, max-age=60' };

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  try {
    const method = event.requestContext?.http?.method;
    if (method && method !== 'GET') return jsonResponse(405, { error: 'Method not allowed' });

    const rawPath = event.rawPath ?? '/';
    const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
    const query = event.queryStringParameters ?? {};

    if (path === '/api/companies') return await handleCompanies(query);
    if (path === '/api/awards') return await handleAwards(query);
    if (path === '/api/open-notices') return await handleOpenNotices(query);
    if (path === '/api/dashboard') return await handleDashboard();
    if (path === '/api/meta') return await handleMeta();

    const companyMatch = path.match(/^\/api\/companies\/(.+)$/);
    if (companyMatch) return await handleCompanyDetail(decodeURIComponent(companyMatch[1]));

    return jsonResponse(404, { error: 'Not found' });
  } catch (error) {
    console.error('API-virhe', error);
    return jsonResponse(500, { error: 'Palvelinvirhe' });
  }
};

async function handleCompanies(query: Query): Promise<APIGatewayProxyResultV2> {
  const limit = clampInt(query.limit, 20, 1, 100);
  const result = await listCompanies({
    limit,
    cursor: query.cursor,
    q: query.q,
    sort: query.sort,
  });

  const items: CompanySummary[] = result.items.map((company) => ({
    companyId: company.companyId,
    name: company.name,
    businessId: company.businessId ?? company.normalizedBusinessId,
    lastWinAt: company.lastWinAt,
    winCount: company.winCount,
    winCount12m: company.winCount12m,
    totalValue12mEur: company.totalValue12mEur,
    summarySnippet: company.summaryFi ? truncate(company.summaryFi, 240) : undefined,
  }));

  const response: CompaniesResponse = {
    items,
    nextCursor: result.nextCursor ?? null,
    total: result.total,
  };
  return jsonResponse(200, response, CACHE_HEADERS);
}

async function handleCompanyDetail(companyId: string): Promise<APIGatewayProxyResultV2> {
  const company = await getCompany(companyId);
  if (!company) return jsonResponse(404, { error: 'Yritystä ei löytynyt' });
  const awards = await queryCompanyAwards(companyId, { limit: 100 });
  const response: CompanyDetailResponse = { company, awards };
  return jsonResponse(200, response, CACHE_HEADERS);
}

const AWARDS_FILTER_SCAN_LIMIT = 10_000;

function awardMatchesText(award: AwardRecord, text: string): boolean {
  return [
    award.noticeTitle,
    award.lotTitle,
    award.contract?.title,
    award.company.name,
    award.buyer?.name,
    ...(award.cpvCodes ?? []),
  ]
    .filter((value): value is string => !!value)
    .some((value) => value.toLowerCase().includes(text));
}

async function handleAwards(query: Query): Promise<APIGatewayProxyResultV2> {
  const limit = clampInt(query.limit, 30, 1, 100);
  const category = itCategoryById(query.category);
  const cpv = query.cpv?.replace(/\D/g, '');
  const text = query.q?.trim().toLowerCase();
  const from = normalizeDate(query.from);
  const to = normalizeDate(query.to);

  if (!category && !cpv && !text) {
    const exclusiveStartKey = decodeCursor<Record<string, unknown>>(query.cursor);
    const page = await queryFeedAwards({ limit, exclusiveStartKey, from, to });
    const response: AwardsResponse = {
      items: page.items,
      nextCursor: page.lastKey ? encodeCursor(page.lastKey) : null,
      count: page.items.length,
    };
    return jsonResponse(200, response, CACHE_HEADERS);
  }

  // Filters are applied in memory over all awards in the date range so a
  // search/filter is not limited to the first 30-row DynamoDB page.
  const offset = Math.max(0, decodeCursor<{ o?: number }>(query.cursor)?.o ?? 0);
  let items = await fetchFeedAwards({ from, to, maxItems: AWARDS_FILTER_SCAN_LIMIT });

  if (category) {
    items = items.filter(
      (award) =>
        award.cpvCategory === category.id ||
        award.cpvCodes.some((code) => category.cpvPrefixes.some((prefix) => code.startsWith(prefix))),
    );
  }

  if (cpv) items = items.filter((award) => award.cpvCodes.some((code) => code.startsWith(cpv)));

  if (text) items = items.filter((award) => awardMatchesText(award, text));

  const page = items.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const response: AwardsResponse = {
    items: page,
    nextCursor: nextOffset < items.length ? encodeCursor({ o: nextOffset }) : null,
    count: page.length,
  };
  return jsonResponse(200, response, CACHE_HEADERS);
}

function stripOpenNoticeInternalFields(notice: OpenNoticeRecord): OpenNoticeRecord {
  const { feedKey: _feedKey, feedSort: _feedSort, expiresAt: _expiresAt, ...publicNotice } = notice;
  return publicNotice;
}

async function handleOpenNotices(query: Query): Promise<APIGatewayProxyResultV2> {
  const limit = clampInt(query.limit, 30, 1, 100);
  const sortRaw = query.sort;
  const sort: OpenNoticeSort =
    sortRaw === 'published' || sortRaw === 'value' ? sortRaw : 'deadline';
  const category = itCategoryById(query.category);
  const cpv = query.cpv?.replace(/\D/g, '') || undefined;
  const text = query.q?.trim() || undefined;

  const stored = await fetchOpenNotices({ maxItems: 10_000 });
  const filtered = filterOpenNotices(stored, {
    categoryId: category?.id,
    cpvPrefix: cpv,
    text,
    sort,
  });

  const offset = Math.max(0, decodeCursor<{ o?: number }>(query.cursor)?.o ?? 0);
  const page = filtered.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const response: OpenNoticesResponse = {
    items: page.map(stripOpenNoticeInternalFields),
    nextCursor: nextOffset < filtered.length ? encodeCursor({ o: nextOffset }) : null,
    count: page.length,
    total: filtered.length,
  };
  return jsonResponse(200, response, CACHE_HEADERS);
}

async function handleDashboard(): Promise<APIGatewayProxyResultV2> {
  const now = new Date();
  const awards = await fetchFeedAwards({
    from: dashboardWindowStart(now),
    to: now.toISOString().slice(0, 10),
    maxItems: 10_000,
  });
  const response: DashboardResponse = buildDashboard(awards, { now });
  return jsonResponse(200, response, { 'Cache-Control': 'public, max-age=60' });
}

async function handleMeta(): Promise<APIGatewayProxyResultV2> {
  const state = await getSyncState();
  const response: MetaResponse = {
    lastSync: state ?? null,
    watchlist: {
      noticeMainType: WATCHLIST.noticeMainType,
      cpvPrefixes: [...WATCHLIST.itCpvPrefixes],
      categories: IT_CATEGORIES.map((category) => ({
        id: category.id,
        labelFi: category.labelFi,
        descriptionFi: category.descriptionFi,
      })),
    },
    modelId: stringEnv('BEDROCK_MODEL_ID', 'eu.amazon.nova-lite-v1:0'),
    source: {
      name: 'Hilma – hankintailmoitukset.fi',
      url: 'https://www.hankintailmoitukset.fi/',
      attribution: 'Lähde: Hilma / hankintailmoitukset.fi (avoin data)',
    },
    generatedAt: new Date().toISOString(),
  };
  return jsonResponse(200, response, { 'Cache-Control': 'public, max-age=300' });
}

function normalizeDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}
