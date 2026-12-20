import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import path from 'node:path';
import {
  HILMA_SEARCH_SELECT,
  HilmaClient,
  IT_CATEGORIES,
  SUMMARY_MAX_TOKENS,
  SUMMARY_PROMPT_VERSION,
  SUMMARY_SYSTEM_PROMPT,
  WATCHLIST,
  buildCompanyFacts,
  buildDashboard,
  buildItCpvSearchFilter,
  buildOpenNoticeFilter,
  buildSummaryInputHash,
  buildSummaryUserPrompt,
  dedupeOpenNotices,
  effectiveAwardDate,
  fallbackSummaryFi,
  filterOpenNotices,
  isPrimaryItCpv,
  itCategoryById,
  matchesCpvPrefixes,
  normalizeName,
  openNoticeRecordFromSearchNotice,
  parseCpvField,
  parseEFormsNotice,
  primaryItCategory,
  toIsoDate,
  type AwardRecord,
  type AwardsResponse,
  type CompaniesResponse,
  type CompanyDetailResponse,
  type CompanyRecord,
  type CompanySummary,
  type MetaResponse,
  type OpenNoticeRecord,
  type OpenNoticeSort,
  type OpenNoticesResponse,
  type SearchNotice,
  type SyncStateRecord,
} from '@hilma/core';

/**
 * Local development API for the React frontend (no AWS required).
 * Fetches real Hilma data directly through @hilma/core, caches raw XML under
 * scripts/out/local-dev/ and serves the same /api/* endpoints as the deployed API.
 *
 * Usage:
 *   npm run dev:api -- --days 30
 *   npm run dev:api -- --months 12 --max-notices 1600 --concurrency 6
 *   VITE_API_PROXY_TARGET=http://localhost:8787 npm run dev:web
 */

interface CliOptions {
  days: number;
  maxNotices: number;
  port: number;
  concurrency: number;
  refresh: boolean;
  bedrock: boolean;
}

function parseArgs(argv: string[]): CliOptions {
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
  const num = (key: string, fallback: number): number => {
    const value = args[key] ? Number(args[key]) : Number.NaN;
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const months = num('months', 0);
  const days = args.days ? num('days', 30) : months > 0 ? Math.round(months * 30.4375) : 30;
  return {
    days,
    maxNotices: num('max-notices', 150),
    port: num('port', 8787),
    concurrency: Math.min(8, num('concurrency', 3)),
    refresh: args.refresh === 'true',
    bedrock: args.bedrock === 'true',
  };
}

const CACHE_DIR = path.resolve(process.cwd(), 'scripts/out/local-dev');
const XML_DIR = path.join(CACHE_DIR, 'xml');
const META_PATH = path.join(CACHE_DIR, 'meta.json');

interface CachedNoticeMeta {
  eFormsId: string;
  procedureId?: string;
  titleFi?: string;
  datePublished?: string;
}

interface CacheFile {
  savedAt: string;
  notices: Record<string, CachedNoticeMeta>;
}

function loadCacheMeta(): CacheFile {
  if (!existsSync(META_PATH)) return { savedAt: new Date(0).toISOString(), notices: {} };
  try {
    return JSON.parse(readFileSync(META_PATH, 'utf8')) as CacheFile;
  } catch {
    return { savedAt: new Date(0).toISOString(), notices: {} };
  }
}

function saveCacheMeta(meta: CacheFile): void {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(META_PATH, JSON.stringify(meta, null, 2), 'utf8');
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (true) {
      const current = next;
      next += 1;
      if (current >= items.length) break;
      results[current] = await fn(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

interface Candidate {
  noticeId: string;
  meta: CachedNoticeMeta;
}

async function collectCandidates(
  client: HilmaClient,
  options: CliOptions,
  cache: CacheFile,
): Promise<{ candidates: Candidate[]; fromIso: string; toIso: string; scanned: number }> {
  const to = new Date();
  const from = new Date(to.getTime() - options.days * 86_400_000);
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  console.log(`Haetaan Hilmasta IT-eForms-jälki-ilmoitukset ${options.days} vrk ajalta...`);
  try {
    const items: SearchNotice[] = [];
    const pageSize = 100;
    // Allow enough search pages for the requested notice count (e.g. 12 months ≈ 1500 notices).
    const maxPages = Math.max(10, Math.ceil(options.maxNotices / pageSize) + 1);
    const result = await client.searchAll(
      {
        filter: `mainType eq 'ContractAwardNotices' and eFormsId ne null and datePublished ge ${fromIso} and (${buildItCpvSearchFilter()})`,
        orderby: 'datePublished desc',
        select: HILMA_SEARCH_SELECT,
      },
      {
        pageSize,
        maxPages,
        onPage: (page) => {
          items.push(...(page.value ?? []));
        },
      },
    );
    console.log(`Haku valmis: ${result.scanned} osumaa, ${result.pages} sivua.`);
    const candidates: Candidate[] = [];
    for (const notice of items) {
      if (!notice?.noticeId || typeof notice.eFormsId !== 'string' || !notice.eFormsId.trim()) continue;
      if (!matchesCpvPrefixes(parseCpvField(notice.cpvCodes))) continue;
      const noticeId = String(notice.noticeId);
      const meta: CachedNoticeMeta = {
        eFormsId: notice.eFormsId,
        procedureId: notice.procedureId != null ? String(notice.procedureId) : undefined,
        titleFi: notice.titleFi ?? notice.titleEn,
        datePublished: notice.datePublished,
      };
      cache.notices[noticeId] = meta;
      candidates.push({ noticeId, meta });
      if (candidates.length >= options.maxNotices) break;
    }
    saveCacheMeta(cache);
    return { candidates, fromIso, toIso, scanned: result.scanned };
  } catch (error) {
    console.warn(
      'Hilma-haku epäonnistui, käytetään paikallista välimuistia:',
      error instanceof Error ? error.message : String(error),
    );
    const candidates: Candidate[] = [];
    for (const [noticeId, meta] of Object.entries(cache.notices)) {
      if (meta.datePublished && meta.datePublished < fromIso) continue;
      candidates.push({ noticeId, meta });
      if (candidates.length >= options.maxNotices) break;
    }
    if (candidates.length === 0) throw error;
    console.log(`Käytetään ${candidates.length} välimuistissa olevaa ilmoitusta.`);
    return { candidates, fromIso, toIso, scanned: candidates.length };
  }
}

async function loadXml(client: HilmaClient, candidate: Candidate, options: CliOptions): Promise<string | null> {
  const xmlPath = path.join(XML_DIR, `${candidate.noticeId}.xml`);
  if (!options.refresh && existsSync(xmlPath)) return readFileSync(xmlPath, 'utf8');
  try {
    const { xml } = await client.getNoticeXml(candidate.noticeId);
    mkdirSync(XML_DIR, { recursive: true });
    writeFileSync(xmlPath, xml, 'utf8');
    return xml;
  } catch (error) {
    console.warn(
      `Ilmoituksen ${candidate.noticeId} haku epäonnistui:`,
      error instanceof Error ? error.message : String(error),
    );
    return existsSync(xmlPath) ? readFileSync(xmlPath, 'utf8') : null;
  }
}

function enrichAward(award: AwardRecord): AwardRecord {
  const publishedDate = award.publishedDate ?? award.publicationDate ?? award.awardDate ?? '1970-01-01';
  return {
    ...award,
    publishedDate,
    feedKey: 'all',
    feedSort: `${publishedDate}#${award.noticeId}#${award.awardKey}`,
  };
}

interface LoadedData {
  awards: AwardRecord[];
  companies: Map<string, CompanyRecord>;
  noticeIds: string[];
  fromIso: string;
  toIso: string;
  scanned: number;
}

async function loadData(client: HilmaClient, options: CliOptions, cache: CacheFile): Promise<LoadedData> {
  const { candidates, fromIso, toIso, scanned } = await collectCandidates(client, options, cache);
  console.log(`Käsitellään ${candidates.length} IT-eForms-ilmoitusta (concurrency ${options.concurrency})...`);
  let processed = 0;
  const xmlList = await mapWithConcurrency(candidates, options.concurrency, async (candidate) => {
    const xml = await loadXml(client, candidate, options);
    processed += 1;
    if (processed % 20 === 0 || processed === candidates.length) {
      console.log(`  ${processed}/${candidates.length} ilmoitusta`);
    }
    return { candidate, xml };
  });

  const allAwards: AwardRecord[] = [];
  const noticeIds: string[] = [];
  for (const { candidate, xml } of xmlList) {
    if (!xml) continue;
    try {
      const parsed = parseEFormsNotice(xml, {
        noticeId: candidate.noticeId,
        eFormsId: candidate.meta.eFormsId,
        procedureId: candidate.meta.procedureId,
        publicationDate: toIsoDate(candidate.meta.datePublished),
        searchTitle: candidate.meta.titleFi,
      });
      const lotMainCpv = new Map(parsed.lots.map((lot) => [lot.lotId, lot.mainCpv]));
      let kept = 0;
      for (const award of parsed.awards) {
        if (!isPrimaryItCpv(lotMainCpv.get(award.lotId))) continue;
        allAwards.push(enrichAward(award));
        kept += 1;
      }
      if (kept > 0) noticeIds.push(candidate.noticeId);
    } catch (error) {
      console.warn(
        `Ilmoituksen ${candidate.noticeId} parsinta epäonnistui:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  allAwards.sort((a, b) => (b.feedSort ?? '').localeCompare(a.feedSort ?? ''));
  console.log(`Valmis: ${noticeIds.length} ilmoitusta, ${allAwards.length} voittoriviä.`);
  const companies = await buildCompanies(allAwards, options);
  console.log(`Yrityksiä: ${companies.size}.`);
  return { awards: allAwards, companies, noticeIds, fromIso, toIso, scanned };
}

async function loadOpenNotices(client: HilmaClient): Promise<OpenNoticeRecord[]> {
  const now = new Date();
  const from = new Date(now.getTime() - 365 * 86_400_000);
  const buildQuery = (useNativeCpv: boolean) => ({
    filter: buildOpenNoticeFilter({
      fromIso: from.toISOString(),
      toIso: now.toISOString(),
      nowIso: now.toISOString(),
      useNativeCpv,
    }),
    orderby: 'datePublished asc',
    select: HILMA_SEARCH_SELECT,
  });
  const fetchItems = async (useNativeCpv: boolean): Promise<SearchNotice[]> => {
    const items: SearchNotice[] = [];
    await client.searchAll(buildQuery(useNativeCpv), {
      pageSize: 100,
      maxPages: 20,
      onPage: (page) => {
        items.push(...(page.value ?? []));
      },
    });
    return items;
  };

  try {
    let items: SearchNotice[];
    try {
      items = await fetchItems(true);
    } catch (error) {
      console.warn(
        'Avoimien kilpailutusten natiivi CPV-suodatin epäonnistui, yritetään ilman:',
        error instanceof Error ? error.message : String(error),
      );
      items = await fetchItems(false);
    }
    const records = items
      .map((notice) => openNoticeRecordFromSearchNotice(notice, { now }))
      .filter((record): record is OpenNoticeRecord => !!record);
    const deduped = dedupeOpenNotices(records);
    console.log(`Avoimia IT-kilpailutuksia: ${deduped.length}.`);
    return deduped;
  } catch (error) {
    console.warn(
      'Avoimien kilpailutusten haku epäonnistui:',
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}

async function generateBedrockSummary(
  facts: ReturnType<typeof buildCompanyFacts>,
  modelId: string,
): Promise<string> {
  const { BedrockRuntimeClient, ConverseCommand } = await import('@aws-sdk/client-bedrock-runtime');
  const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'eu-north-1' });
  const response = await client.send(
    new ConverseCommand({
      modelId,
      system: [{ text: SUMMARY_SYSTEM_PROMPT }],
      messages: [{ role: 'user', content: [{ text: buildSummaryUserPrompt(facts) }] }],
      inferenceConfig: { maxTokens: SUMMARY_MAX_TOKENS, temperature: 0.2, topP: 0.9 },
    }),
  );
  const text = (response.output?.message?.content ?? [])
    .map((part) => ('text' in part && typeof part.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();
  if (text.length < 40) throw new Error('Tyhjä tai liian lyhyt vastaus');
  return text.slice(0, 4000);
}

async function buildCompanies(awards: AwardRecord[], options: CliOptions): Promise<Map<string, CompanyRecord>> {
  const byCompany = new Map<string, AwardRecord[]>();
  for (const award of awards) {
    const list = byCompany.get(award.companyId);
    if (list) list.push(award);
    else byCompany.set(award.companyId, [award]);
  }
  const now = new Date();
  const nowIso = now.toISOString();
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const modelId = process.env.BEDROCK_MODEL_ID ?? 'eu.amazon.nova-lite-v1:0';
  const companies = new Map<string, CompanyRecord>();
  if (options.bedrock) console.log(`Generoidaan AI-yhteenvedot Bedrockilla (${modelId})...`);

  for (const [companyId, companyAwards] of byCompany.entries()) {
    const sorted = [...companyAwards].sort((a, b) => (b.publishedDate ?? '').localeCompare(a.publishedDate ?? ''));
    const latest = sorted[0];
    const name = latest.company.name ?? companyId;
    const dates = sorted.map(effectiveAwardDate).filter((date): date is string => !!date).sort();
    const firstWinAt = dates[0];
    const lastWinAt = dates[dates.length - 1];
    const last12 = sorted.filter((award) => {
      const date = effectiveAwardDate(award);
      return !!date && date >= cutoffIso;
    });
    const totalValue12mEur = last12.reduce(
      (sum, award) => (award.value?.currency === 'EUR' ? sum + award.value.amount : sum),
      0,
    );
    const buyerCounts = new Map<string, number>();
    const categoryCounts = new Map<string, number>();
    const aliases = new Set<string>();
    for (const award of sorted) {
      if (award.buyer?.name) buyerCounts.set(award.buyer.name, (buyerCounts.get(award.buyer.name) ?? 0) + 1);
      const category = award.cpvCategory ?? primaryItCategory(award.cpvCodes ?? []);
      if (category) categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
      if (award.company.name) aliases.add(award.company.name);
    }
    const buyersTop = Array.from(buyerCounts.entries())
      .map(([buyerName, count]) => ({ name: buyerName, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fi'))
      .slice(0, 5);
    const cpvCategories = Array.from(categoryCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id)
      .slice(0, 5);
    const base: CompanyRecord = {
      companyId,
      name,
      businessId: latest.company.businessId,
      normalizedBusinessId: latest.company.normalizedBusinessId,
      country: latest.company.country,
      aliases: Array.from(aliases).slice(0, 8),
      nameSearch: normalizeName(name),
      firstWinAt,
      lastWinAt,
      winCount: sorted.length,
      winCount12m: last12.length,
      totalValue12mEur,
      totalValue12mCurrency: 'EUR',
      cpvCategories,
      buyersTop,
      summaryDue: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const facts = buildCompanyFacts(base, sorted, now);
    const inputHash = buildSummaryInputHash(facts);
    let summaryFi = fallbackSummaryFi(facts);
    let summaryModelId = 'local-fallback';
    let summaryFallback = true;
    if (options.bedrock) {
      try {
        summaryFi = await generateBedrockSummary(facts, modelId);
        summaryModelId = modelId;
        summaryFallback = false;
      } catch (error) {
        console.warn(
          `Bedrock-yhteenveto epäonnistui (${name}):`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    companies.set(companyId, {
      ...base,
      summaryFi,
      summaryGeneratedAt: nowIso,
      summaryModelId,
      summaryPromptVersion: SUMMARY_PROMPT_VERSION,
      summaryInputHash: inputHash,
      summaryFallback,
    });
  }
  return companies;
}

interface ApiContext {
  awards: AwardRecord[];
  companies: Map<string, CompanyRecord>;
  openNotices: OpenNoticeRecord[];
  lastSync: SyncStateRecord;
  modelId: string;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(body));
}

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeOffsetCursor(cursor: string | null): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: number };
    return typeof parsed.o === 'number' && parsed.o >= 0 ? parsed.o : 0;
  } catch {
    return 0;
  }
}

function parseLimit(raw: string | null, fallback: number): number {
  const value = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isFinite(value)) return fallback;
  return Math.min(100, Math.max(1, value));
}

function normalizeDate(value: string | null): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}

function companiesHandler(ctx: ApiContext, params: URLSearchParams): { status: number; body: unknown } {
  const limit = parseLimit(params.get('limit'), 24);
  const q = params.get('q')?.trim();
  const sort = params.get('sort') ?? 'recent';
  let list = Array.from(ctx.companies.values());
  if (q) {
    const qNorm = normalizeName(q);
    list = list.filter((company) => {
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
  list.sort((a, b) => {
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
  const offset = decodeOffsetCursor(params.get('cursor'));
  const page = list.slice(offset, offset + limit);
  const items: CompanySummary[] = page.map((company) => ({
    companyId: company.companyId,
    name: company.name,
    businessId: company.businessId ?? company.normalizedBusinessId,
    lastWinAt: company.lastWinAt,
    winCount: company.winCount,
    winCount12m: company.winCount12m,
    totalValue12mEur: company.totalValue12mEur,
    summarySnippet: company.summaryFi ? truncate(company.summaryFi, 240) : undefined,
  }));
  const nextOffset = offset + page.length;
  const body: CompaniesResponse = {
    items,
    nextCursor: nextOffset < list.length ? encodeOffsetCursor(nextOffset) : null,
    total: list.length,
  };
  return { status: 200, body };
}

function awardsHandler(ctx: ApiContext, params: URLSearchParams): { status: number; body: unknown } {
  const limit = parseLimit(params.get('limit'), 30);
  const category = itCategoryById(params.get('category') ?? undefined);
  const cpv = params.get('cpv')?.replace(/\D/g, '');
  const text = params.get('q')?.trim().toLowerCase();
  const from = normalizeDate(params.get('from'));
  const to = normalizeDate(params.get('to'));
  let items = ctx.awards;
  if (from || to) {
    items = items.filter((award) => {
      const date = award.publishedDate ?? '';
      return (!from || date >= from) && (!to || date <= to);
    });
  }
  if (category) {
    items = items.filter(
      (award) =>
        award.cpvCategory === category.id ||
        award.cpvCodes.some((code) => category.cpvPrefixes.some((prefix) => code.startsWith(prefix))),
    );
  }
  if (cpv) items = items.filter((award) => award.cpvCodes.some((code) => code.startsWith(cpv)));
  if (text) {
    items = items.filter((award) =>
      [
        award.noticeTitle,
        award.lotTitle,
        award.contract?.title,
        award.company.name,
        award.buyer?.name,
        ...(award.cpvCodes ?? []),
      ]
        .filter((value): value is string => !!value)
        .some((value) => value.toLowerCase().includes(text)),
    );
  }
  const offset = decodeOffsetCursor(params.get('cursor'));
  const page = items.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const body: AwardsResponse = {
    items: page,
    nextCursor: nextOffset < items.length ? encodeOffsetCursor(nextOffset) : null,
    count: page.length,
  };
  return { status: 200, body };
}

function openNoticesHandler(ctx: ApiContext, params: URLSearchParams): { status: number; body: unknown } {
  const limit = parseLimit(params.get('limit'), 30);
  const sortRaw = params.get('sort');
  const sort: OpenNoticeSort =
    sortRaw === 'published' || sortRaw === 'value' ? sortRaw : 'deadline';
  const category = itCategoryById(params.get('category') ?? undefined);
  const cpv = params.get('cpv')?.replace(/\D/g, '') || undefined;
  const text = params.get('q')?.trim() || undefined;
  const filtered = filterOpenNotices(ctx.openNotices, {
    categoryId: category?.id,
    cpvPrefix: cpv,
    text,
    sort,
  });
  const offset = decodeOffsetCursor(params.get('cursor'));
  const page = filtered.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const body: OpenNoticesResponse = {
    items: page,
    nextCursor: nextOffset < filtered.length ? encodeOffsetCursor(nextOffset) : null,
    count: page.length,
    total: filtered.length,
  };
  return { status: 200, body };
}

function companyHandler(ctx: ApiContext, companyId: string): { status: number; body: unknown } {
  const company = ctx.companies.get(companyId);
  if (!company) return { status: 404, body: { error: 'Yritystä ei löytynyt' } };
  const awards = ctx.awards.filter((award) => award.companyId === companyId).slice(0, 100);
  const body: CompanyDetailResponse = { company, awards };
  return { status: 200, body };
}

function dashboardHandler(ctx: ApiContext): { status: number; body: unknown } {
  return { status: 200, body: buildDashboard(ctx.awards, { now: new Date() }) };
}

function metaHandler(ctx: ApiContext): { status: number; body: unknown } {
  const body: MetaResponse = {
    lastSync: ctx.lastSync,
    watchlist: {
      noticeMainType: WATCHLIST.noticeMainType,
      cpvPrefixes: [...WATCHLIST.itCpvPrefixes],
      categories: IT_CATEGORIES.map((category) => ({
        id: category.id,
        labelFi: category.labelFi,
        descriptionFi: category.descriptionFi,
      })),
    },
    modelId: ctx.modelId,
    source: {
      name: 'Hilma – hankintailmoitukset.fi',
      url: 'https://www.hankintailmoitukset.fi/',
      attribution: 'Lähde: Hilma / hankintailmoitukset.fi (avoin data)',
    },
    generatedAt: new Date().toISOString(),
  };
  return { status: 200, body };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const apiKey = process.env.HILMA_API_KEY;
  if (!apiKey) throw new Error('HILMA_API_KEY puuttuu .env-tiedostosta.');
  const client = new HilmaClient({ apiKey });
  const cache = loadCacheMeta();
  const data = await loadData(client, options, cache);
  const openNotices = await loadOpenNotices(client);
  const ctx: ApiContext = {
    awards: data.awards,
    companies: data.companies,
    openNotices,
    lastSync: {
      key: 'sync',
      lastSyncFrom: data.fromIso,
      lastSyncTo: data.toIso,
      lastSuccessfulAt: new Date().toISOString(),
      lastScanned: data.scanned,
      lastItMatched: data.noticeIds.length,
      lastEnqueued: 0,
      updatedAt: new Date().toISOString(),
    },
    modelId: options.bedrock ? (process.env.BEDROCK_MODEL_ID ?? 'eu.amazon.nova-lite-v1:0') : 'local-fallback',
  };

  const server = createServer((req, res) => {
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
      });
      res.end();
      return;
    }
    if (method !== 'GET') {
      json(res, 405, { error: 'Method not allowed' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    console.log(`${new Date().toISOString()} ${method} ${url.pathname}${url.search}`);
    try {
      if (pathname === '/api/companies') {
        const result = companiesHandler(ctx, url.searchParams);
        json(res, result.status, result.body);
        return;
      }
      if (pathname === '/api/awards') {
        const result = awardsHandler(ctx, url.searchParams);
        json(res, result.status, result.body);
        return;
      }
      if (pathname === '/api/open-notices') {
        const result = openNoticesHandler(ctx, url.searchParams);
        json(res, result.status, result.body);
        return;
      }
      if (pathname === '/api/dashboard') {
        const result = dashboardHandler(ctx);
        json(res, result.status, result.body);
        return;
      }
      if (pathname === '/api/meta') {
        const result = metaHandler(ctx);
        json(res, result.status, result.body);
        return;
      }
      const match = pathname.match(/^\/api\/companies\/(.+)$/);
      if (match) {
        const result = companyHandler(ctx, decodeURIComponent(match[1]));
        json(res, result.status, result.body);
        return;
      }
      json(res, 404, { error: 'Not found' });
    } catch (error) {
      console.error('Paikallisen API:n virhe', error);
      json(res, 500, { error: 'Paikallisen API:n virhe' });
    }
  });

  server.listen(options.port, () => {
    console.log(`\nPaikallinen Hilma-API käynnissä: http://localhost:${options.port}`);
    console.log(`Yrityksiä: ${ctx.companies.size}, voittorivejä: ${ctx.awards.length}, avoimia kilpailutuksia: ${ctx.openNotices.length}`);
    console.log(
      `Aja frontti toisessa terminaalissa: VITE_API_PROXY_TARGET=http://localhost:${options.port} npm run dev:web`,
    );
  });
}

main().catch((error) => {
  console.error('Paikallisen API:n käynnistys epäonnistui:', error);
  process.exit(1);
});
