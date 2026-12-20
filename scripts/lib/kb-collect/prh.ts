import { readFileSync } from 'node:fs';
import { normalizeBusinessId } from '@hilma/core';
import type { CandidateDocument } from './types';
import { fetchText } from './http';

export interface PrhRawArtifact {
  period: string;
  content: string;
}

export interface PrhCollectionResult {
  candidates: CandidateDocument[];
  periods: string[];
  raw?: PrhRawArtifact;
  errors: string[];
  notes: string[];
}

interface XbrlContext {
  instant?: string;
  startDate?: string;
  endDate?: string;
  mcy?: string;
}

interface RawFact {
  name: string;
  contextRef?: string;
  text: string;
}

interface StatementRow {
  label: string;
  values: Map<string, number>;
}

let labelCache: Record<string, string> | undefined;

/** Finnish labels for fi_MC dimension members, extracted from the SBR taxonomy (CC BY 4.0). */
function getMemberLabels(): Record<string, string> {
  if (!labelCache) {
    try {
      const raw = readFileSync(new URL('./fi-mc-labels.json', import.meta.url), 'utf8');
      const parsed = JSON.parse(raw) as { labels?: Record<string, string> };
      labelCache = parsed.labels ?? {};
    } catch {
      labelCache = {};
    }
  }
  return labelCache;
}

function attrValue(raw: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(raw);
  return match?.[1];
}

function parseContexts(xml: string): Map<string, XbrlContext> {
  const contexts = new Map<string, XbrlContext>();
  const contextRe = /<context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/context>/gi;
  let match: RegExpExecArray | null;
  while ((match = contextRe.exec(xml)) !== null) {
    const body = match[2] ?? '';
    const instant = /<(?:[\w.-]+:)?instant>([^<]+)<\/(?:[\w.-]+:)?instant>/i.exec(body)?.[1]?.trim();
    const startDate = /<(?:[\w.-]+:)?startDate>([^<]+)<\/(?:[\w.-]+:)?startDate>/i.exec(body)?.[1]?.trim();
    const endDate = /<(?:[\w.-]+:)?endDate>([^<]+)<\/(?:[\w.-]+:)?endDate>/i.exec(body)?.[1]?.trim();
    let mcy: string | undefined;
    const memberRe =
      /<(?:[\w.-]+:)?explicitMember\b[^>]*\bdimension="([^"]+)"[^>]*>([^<]+)<\/(?:[\w.-]+:)?explicitMember>/gi;
    let memberMatch: RegExpExecArray | null;
    while ((memberMatch = memberRe.exec(body)) !== null) {
      if (memberMatch[1] === 'fi_dim:MCY') mcy = memberMatch[2].trim();
    }
    contexts.set(match[1], { instant, startDate, endDate, mcy });
  }
  return contexts;
}

function parseFacts(xml: string): RawFact[] {
  const facts: RawFact[] = [];
  const factRe =
    /<(?:[\w.-]+:)?(mi53|md103|si168|di120|di121|si289)\b([^>]*)>([^<]*)<\/[^>]+>/g;
  let match: RegExpExecArray | null;
  while ((match = factRe.exec(xml)) !== null) {
    facts.push({
      name: match[1],
      contextRef: attrValue(match[2] ?? '', 'contextRef'),
      text: (match[3] ?? '').trim(),
    });
  }
  return facts;
}

function memberCode(member?: string): string | undefined {
  if (!member) return undefined;
  const part = member.split(':')[1] ?? member;
  return part.startsWith('x') ? part : undefined;
}

function buildRows(
  facts: RawFact[],
  contexts: Map<string, XbrlContext>,
  concept: 'mi53' | 'md103',
  labels: Record<string, string>,
  periodKeyFor: (context: XbrlContext) => string | undefined,
): StatementRow[] {
  const rowsByLabel = new Map<string, StatementRow>();
  for (const fact of facts) {
    if (fact.name !== concept || !fact.contextRef) continue;
    const value = Number(fact.text.replace(',', '.'));
    if (!Number.isFinite(value)) continue;
    const context = contexts.get(fact.contextRef);
    if (!context) continue;
    const code = memberCode(context.mcy);
    const label = (code && labels[code]) || context.mcy || 'Tuntematon erä';
    const periodKey = periodKeyFor(context);
    if (!periodKey) continue;
    let row = rowsByLabel.get(label);
    if (!row) {
      row = { label, values: new Map<string, number>() };
      rowsByLabel.set(label, row);
    }
    if (!row.values.has(periodKey)) row.values.set(periodKey, value);
  }
  return Array.from(rowsByLabel.values());
}

function rowIsNonZero(row: StatementRow): boolean {
  for (const value of row.values.values()) {
    if (Math.abs(value) > 0.000001) return true;
  }
  return false;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('fi-FI', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function collectPeriods(rows: StatementRow[]): string[] {
  const periods = new Set<string>();
  for (const row of rows) {
    for (const key of row.values.keys()) periods.add(key);
  }
  return Array.from(periods).sort().reverse();
}

function markdownTable(rows: StatementRow[], periods: string[]): string {
  if (rows.length === 0) return '';
  const header = `| Erä | ${periods.map((period) => `Päättyy ${period}`).join(' | ')} |`;
  const separator = `| --- | ${periods.map(() => '---:').join(' | ')} |`;
  const body = rows.map((row) => {
    const cells = periods.map((period) => {
      const value = row.values.get(period);
      return value === undefined ? '–' : formatNumber(value);
    });
    return `| ${row.label} | ${cells.join(' | ')} |`;
  });
  return [header, separator, ...body].join('\n');
}

function buildMarkdown(companyName: string, businessId: string, xml: string): string | undefined {
  const contexts = parseContexts(xml);
  const facts = parseFacts(xml);
  const labels = getMemberLabels();
  const factText = (name: string): string | undefined => facts.find((fact) => fact.name === name)?.text;
  const ytjName = factText('si168') ?? companyName;
  const ytjBusinessId = factText('si289') ?? businessId;
  const periodStart = factText('di120');
  const periodEnd = factText('di121');

  const rowCap = 120;
  const balanceRows = buildRows(facts, contexts, 'mi53', labels, (ctx) => ctx.instant ?? ctx.endDate)
    .filter(rowIsNonZero)
    .slice(0, rowCap);
  const incomeRows = buildRows(facts, contexts, 'md103', labels, (ctx) => ctx.endDate ?? ctx.instant)
    .filter(rowIsNonZero)
    .slice(0, rowCap);
  if (balanceRows.length === 0 && incomeRows.length === 0) return undefined;

  const lines: string[] = [`# ${ytjName} — tilinpäätös ${periodEnd ?? ''}`.trim(), ''];
  lines.push(`Y-tunnus: ${ytjBusinessId}`);
  if (periodStart || periodEnd) {
    lines.push(`Raportointijakso: ${periodStart ?? '?'} – ${periodEnd ?? '?'}`);
  }
  lines.push('Lähde: Patentti- ja rekisterihallitus, avoin data: digitaalinen tilinpäätös (XBRL), CC BY 4.0');
  lines.push('Huom: Luvut perustuvat PRH:n XBRL-rajapinnan vakioituihin dimensioihin ja SBR-taksonomian suomenkielisiin labeleihin. Nollarivit on jätetty pois.');
  lines.push('');

  if (balanceRows.length > 0) {
    lines.push('## Tase (kirjanpitoarvot, EUR)');
    lines.push('');
    lines.push(markdownTable(balanceRows, collectPeriods(balanceRows)));
    lines.push('');
  }
  if (incomeRows.length > 0) {
    lines.push('## Tuloslaskelma (tilikauden rahallinen kertymä, EUR)');
    lines.push('');
    lines.push(markdownTable(incomeRows, collectPeriods(incomeRows)));
    lines.push('');
  }
  return lines.join('\n').trim();
}

/**
 * Fetches digital financial statement data (iXBRL) from PRH open data when available.
 * Only ~5 % of financial statements are filed in iXBRL, so an empty result is normal.
 * Docs: https://avoindata.prh.fi/fi/xbrl/swagger-ui (CC BY 4.0)
 */
export async function fetchPrhFinancialStatements(
  companyName: string,
  businessId: string,
): Promise<PrhCollectionResult> {
  const normalized = normalizeBusinessId(businessId);
  if (!normalized) return { candidates: [], periods: [], errors: [], notes: [] };
  const base = 'https://avoindata.prh.fi/opendata-xbrl-api/v3';
  const listUrl = `${base}/financials?businessId=${encodeURIComponent(normalized)}`;
  const result: PrhCollectionResult = { candidates: [], periods: [], errors: [], notes: [] };

  try {
    const listResponse = await fetchText(listUrl, {
      timeoutMs: 12_000,
      maxBytes: 500_000,
      accept: 'application/json',
    });
    if (listResponse.status < 200 || listResponse.status >= 300) {
      result.errors.push(`PRH XBRL: tilikausihaku epäonnistui (HTTP ${listResponse.status})`);
      return result;
    }
    const parsed = JSON.parse(listResponse.text) as { financials?: unknown[] };
    const periods = (Array.isArray(parsed.financials) ? parsed.financials : [])
      .map((item) => {
        if (!item || typeof item !== 'object') return undefined;
        const financialDate = (item as Record<string, unknown>).financialDate;
        return typeof financialDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(financialDate)
          ? financialDate
          : undefined;
      })
      .filter((value): value is string => !!value)
      .sort()
      .reverse();
    result.periods = periods;
    if (periods.length === 0) return result;

    const latestPeriod = periods[0];
    const xmlUrl = `${base}/financial?businessId=${encodeURIComponent(normalized)}&financialDate=${encodeURIComponent(latestPeriod)}`;
    const xmlResponse = await fetchText(xmlUrl, {
      timeoutMs: 15_000,
      maxBytes: 3_000_000,
      accept: 'application/xml,text/xml,*/*',
    });
    if (xmlResponse.status < 200 || xmlResponse.status >= 300) {
      result.errors.push(`PRH XBRL: tilinpäätös ${latestPeriod} epäonnistui (HTTP ${xmlResponse.status})`);
      return result;
    }
    const xml = xmlResponse.text;
    result.raw = { period: latestPeriod, content: xml };
    const markdown = buildMarkdown(companyName, normalized, xml);
    if (markdown) {
      result.candidates.push({
        documentType: 'financial_statement',
        title: `${companyName} — tilinpäätös ${latestPeriod}`,
        publishedDate: latestPeriod,
        sourceUrl: xmlUrl,
        source: 'prh',
        format: 'markdown',
        content: markdown,
        contentType: 'text/markdown',
        note: 'PRH avoin data, XBRL (CC BY 4.0)',
      });
    } else {
      result.notes.push(`PRH XBRL: tilikausi ${latestPeriod} löytyi, mutta luettavia rivejä ei muodostettu`);
    }
  } catch (error) {
    result.errors.push(`PRH XBRL: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}
