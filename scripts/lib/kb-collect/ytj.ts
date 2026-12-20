import { normalizeBusinessId } from '@hilma/core';
import { fetchText } from './http';

export interface YtjCompanyInfo {
  businessId: string;
  currentName?: string;
  names: string[];
  websiteUrl?: string;
  mainBusinessLine?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

function stringField(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number') return String(value);
  const record = asRecord(value);
  if (record) {
    if (typeof record.value === 'string') return record.value.trim() || undefined;
    if (typeof record.url === 'string') return record.url.trim() || undefined;
  }
  return undefined;
}

function toHttpsUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withProtocol);
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Fetches company basic information from the PRH/YTJ open data API.
 * The API is keyless and licensed under CC BY 4.0.
 * Endpoint documentation: https://avoindata.prh.fi/fi/ytj/swagger-ui
 */
export async function fetchYtjCompanyInfo(businessId: string): Promise<YtjCompanyInfo | undefined> {
  const normalized = normalizeBusinessId(businessId);
  if (!normalized) return undefined;
  const url = `https://avoindata.prh.fi/opendata-ytj-api/v3/companies?businessId=${encodeURIComponent(normalized)}`;
  const response = await fetchText(url, {
    timeoutMs: 12_000,
    maxBytes: 1_000_000,
    accept: 'application/json',
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`YTJ-haku epäonnistui (HTTP ${response.status})`);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(response.text) as Record<string, unknown>;
  } catch {
    throw new Error('YTJ-vastaus ei ole kelvollista JSONia');
  }
  const companies = asArray(parsed.companies).map(asRecord).filter((item): item is Record<string, unknown> => !!item);
  const matched =
    companies.find((item) => stringField(item.businessId) === normalized) ?? companies[0];
  if (!matched) return undefined;

  const nameEntries = asArray(matched.names)
    .map(asRecord)
    .filter((item): item is Record<string, unknown> => !!item);
  const names = nameEntries
    .map((entry) => (typeof entry.name === 'string' ? entry.name.trim() : ''))
    .filter(Boolean);
  const activeNames = nameEntries.filter((entry) => !entry.endDate);
  const primary =
    activeNames.find((entry) => String(entry.type ?? '') === '1' && typeof entry.name === 'string') ??
    activeNames.find((entry) => typeof entry.name === 'string') ??
    nameEntries.find((entry) => typeof entry.name === 'string');
  const currentName = primary && typeof primary.name === 'string' ? primary.name.trim() : undefined;

  const businessLine = asRecord(matched.mainBusinessLine);
  const descriptions = asArray(businessLine?.descriptions)
    .map(asRecord)
    .filter((item): item is Record<string, unknown> => !!item);
  const mainBusinessLine =
    descriptions.find((item) => String(item.languageCode ?? '') === '1' && typeof item.description === 'string')
      ?.description?.toString() ??
    descriptions.find((item) => String(item.languageCode ?? '') === '3' && typeof item.description === 'string')
      ?.description?.toString() ??
    descriptions.find((item) => typeof item.description === 'string')?.description?.toString();

  const website = asRecord(matched.website);
  const websiteUrl = toHttpsUrl(stringField(website?.url) ?? stringField(matched.website));

  return {
    businessId: normalized,
    currentName,
    names,
    websiteUrl,
    mainBusinessLine: mainBusinessLine?.trim() || undefined,
  };
}
