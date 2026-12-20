import { normalizeBusinessId } from '@hilma/core';
import { fetchText } from './http';
import type { KrekCompanyDates } from './types';

const KREK_API_BASE = 'https://avoindata.prh.fi/opendata-registerednotices-api/v3';

/**
 * PRH KREK (registered notices) open data API, CC BY 4.0.
 * Docs: https://avoindata.prh.fi/fi/krek/swagger-ui
 *
 * This module deliberately extracts ONLY date fields. The raw response contains
 * names, addresses and other details that must not end up in the collected data.
 */

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

const DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/;

/** Accepts ISO or "YYYY-MM-DD HH:mm:ss" values and returns YYYY-MM-DD. */
function parseDateOnly(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = DATE_PREFIX.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1800 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function latestDate(value: unknown): string | undefined {
  let latest: string | undefined;
  for (const entry of asArray(value)) {
    const record = asRecord(entry);
    const date = parseDateOnly(record?.registrationDate);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest;
}

export function krekCompanyUrl(businessId: string): string {
  const normalized = normalizeBusinessId(businessId) ?? businessId;
  return `${KREK_API_BASE}/${encodeURIComponent(normalized)}`;
}

export async function fetchKrekCompanyDates(
  businessId: string,
): Promise<KrekCompanyDates | undefined> {
  const normalized = normalizeBusinessId(businessId);
  if (!normalized) return undefined;
  const response = await fetchText(krekCompanyUrl(normalized), {
    timeoutMs: 12_000,
    maxBytes: 1_000_000,
    accept: 'application/json',
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`KREK-haku epäonnistui (HTTP ${response.status})`);
  }
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = asRecord(JSON.parse(response.text));
  } catch {
    throw new Error('KREK-vastaus ei ole kelvollista JSONia');
  }
  if (!parsed) throw new Error('KREK-vastaus ei ole yritysobjekti');

  const businessIdRecord = asRecord(parsed.businessId);
  const registrationDate =
    parseDateOnly(parsed.registrationDate) ?? parseDateOnly(businessIdRecord?.registrationDate);
  const endDate = parseDateOnly(parsed.endDate);
  const lastModifiedDate = parseDateOnly(parsed.lastModified);
  const latestRegisteredNoticeDate = latestDate(parsed.publicNotices);

  if (!registrationDate && !endDate && !lastModifiedDate && !latestRegisteredNoticeDate) {
    return undefined;
  }

  const dates: KrekCompanyDates = {
    registrationDate,
    registrationYear: registrationDate ? Number(registrationDate.slice(0, 4)) : undefined,
    endDate,
    lastModifiedDate,
    latestRegisteredNoticeDate,
  };
  return dates;
}

export function renderKrekDatesMarkdown(dates: KrekCompanyDates): string {
  const lines = ['# Yrityksen ajankohdat (PRH KREK)', ''];
  if (dates.registrationDate) {
    const year = dates.registrationYear ? ` (vuosi ${dates.registrationYear})` : '';
    lines.push(`- Rekisteröintipäivä: ${dates.registrationDate}${year}`);
  }
  if (dates.endDate) lines.push(`- Lakkaamispäivä: ${dates.endDate}`);
  if (dates.latestRegisteredNoticeDate) {
    lines.push(`- Viimeisin kaupparekisteri-ilmoitus: ${dates.latestRegisteredNoticeDate}`);
  }
  if (dates.lastModifiedDate) lines.push(`- Tieto päivitetty: ${dates.lastModifiedDate}`);
  lines.push('', '_Lähde: PRH avoin data (KREK), CC BY 4.0. Vain päivämäärät, ei henkilötietoja._', '');
  return lines.join('\n');
}
