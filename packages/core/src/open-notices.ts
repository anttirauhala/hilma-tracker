import { normalizeBusinessId, toIsoDate } from './companies';
import {
  buildItCpvSearchFilter,
  itCategoryById,
  matchesCpvPrefixes,
  parseCpvField,
  primaryItCategory,
} from './config/watchlist';
import { buildNoticeSourceUrl } from './eforms/parser';
import type {
  OpenNoticeRecord,
  OpenNoticeSort,
  PartyRef,
  SearchNotice,
} from './types';

export const OPEN_NOTICE_MAIN_TYPE = 'ContractNotices';
export const OPEN_NOTICE_FEED_KEY = 'open';

const TTL_GRACE_SECONDS = 86_400;

export interface OpenNoticeFilterInput {
  /** Publication date start (when the competition was opened), ISO timestamp. */
  fromIso: string;
  /** Publication date end (when the competition was opened), ISO timestamp. */
  toIso: string;
  /** Only notices whose submission deadline is after this instant are included. */
  nowIso: string;
  useNativeCpv?: boolean;
}

/**
 * Search filter for currently open IT tenders. "Backfill 12 kk" means filtering
 * by datePublished over the last 12 months; expirationDate > now keeps only
 * notices that are still open.
 */
export function buildOpenNoticeFilter(input: OpenNoticeFilterInput): string {
  const parts = [
    `mainType eq '${OPEN_NOTICE_MAIN_TYPE}'`,
    // Only eForms notices: matches the award sync and gives a valid full-notice read path.
    'eFormsId ne null',
    'isPlan eq false',
    'isCancelled eq false',
    `datePublished ge ${input.fromIso}`,
    `datePublished le ${input.toIso}`,
    `expirationDate gt ${input.nowIso}`,
  ];
  if (input.useNativeCpv !== false) {
    parts.push(`(${buildItCpvSearchFilter()})`);
  }
  return parts.join(' and ');
}

function normalizeIsoTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

function normalizeStringList(value: string[] | string | undefined): string[] | undefined {
  if (Array.isArray(value)) {
    const list = value.map((item) => String(item).trim()).filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  if (typeof value === 'string') {
    const list = value
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  return undefined;
}

function buildOpenNoticeBuyer(notice: SearchNotice): PartyRef | undefined {
  const name = notice.organisationNameFi?.trim() || undefined;
  const businessId = notice.organisationNationalRegistrationNumber?.trim() || undefined;
  if (!name && !businessId) return undefined;
  return {
    name,
    businessId,
    normalizedBusinessId: normalizeBusinessId(businessId),
  };
}

/**
 * Converts a Hilma search hit into an open-notice record.
 * Returns undefined for non-IT, non-eForms, planned, cancelled or already expired notices.
 */
export function openNoticeRecordFromSearchNotice(
  notice: SearchNotice,
  options: { now?: Date } = {},
): OpenNoticeRecord | undefined {
  const noticeId = notice.noticeId != null ? String(notice.noticeId).trim() : '';
  if (!noticeId) return undefined;
  if (notice.mainType && notice.mainType !== OPEN_NOTICE_MAIN_TYPE) return undefined;
  if (notice.isPlan === true || notice.isCancelled === true) return undefined;
  if (typeof notice.eFormsId !== 'string' || !notice.eFormsId.trim()) return undefined;

  const cpvCodes = parseCpvField(notice.cpvCodes);
  if (!matchesCpvPrefixes(cpvCodes)) return undefined;

  const deadline = normalizeIsoTimestamp(notice.expirationDate);
  if (!deadline) return undefined;
  const deadlineMs = Date.parse(deadline);
  const now = options.now ?? new Date();
  if (deadlineMs <= now.getTime()) return undefined;

  const procedureId = notice.procedureId != null ? String(notice.procedureId).trim() || undefined : undefined;
  const eFormsId = notice.eFormsId.trim();
  const nowIso = now.toISOString();
  const estimatedValue =
    typeof notice.estimatedValue === 'number' && Number.isFinite(notice.estimatedValue)
      ? notice.estimatedValue
      : undefined;

  return {
    noticeId,
    procedureId,
    eFormsId,
    titleFi: notice.titleFi?.trim() || undefined,
    titleEn: notice.titleEn?.trim() || undefined,
    descriptionFi: notice.descriptionFi?.trim() || undefined,
    buyer: buildOpenNoticeBuyer(notice),
    cpvCodes,
    cpvCategory: primaryItCategory(cpvCodes),
    nutsCodes: normalizeStringList(notice.nutsCodes),
    publishedDate: toIsoDate(notice.datePublished),
    deadline,
    deadlineDate: toIsoDate(deadline),
    estimatedValue,
    currency: notice.currency?.trim() || undefined,
    procedureType: notice.procedureType?.trim() || undefined,
    procurementTypeCode: notice.procurementTypeCode?.trim() || undefined,
    procurementDocumentsUrl: notice.procurementDocumentsUrl?.trim() || undefined,
    sourceUrl: buildNoticeSourceUrl({ noticeId, procedureId, eFormsId }),
    mainType: notice.mainType,
    createdAt: nowIso,
    updatedAt: nowIso,
    feedKey: OPEN_NOTICE_FEED_KEY,
    feedSort: `${deadline}#${noticeId}`,
    expiresAt: Math.floor(deadlineMs / 1000) + TTL_GRACE_SECONDS,
  };
}

export function isOpenNoticeActive(record: OpenNoticeRecord, nowMs = Date.now()): boolean {
  const deadlineMs = Date.parse(record.deadline);
  return Number.isFinite(deadlineMs) && deadlineMs > nowMs;
}

function isNewerOpenNoticeVersion(candidate: OpenNoticeRecord, existing: OpenNoticeRecord): boolean {
  const publishedCompare = (candidate.publishedDate ?? '').localeCompare(existing.publishedDate ?? '');
  if (publishedCompare !== 0) return publishedCompare > 0;
  const candidateId = Number(candidate.noticeId);
  const existingId = Number(existing.noticeId);
  if (Number.isFinite(candidateId) && Number.isFinite(existingId) && candidateId !== existingId) {
    return candidateId > existingId;
  }
  return candidate.noticeId.localeCompare(existing.noticeId) > 0;
}

/**
 * Latest notice per procedure wins (e.g. a corrigendum replaces the original
 * notice with the same procedureId).
 */
export function dedupeOpenNotices(notices: OpenNoticeRecord[]): OpenNoticeRecord[] {
  const byKey = new Map<string, OpenNoticeRecord>();
  for (const notice of notices) {
    const key = notice.procedureId ? `procedure:${notice.procedureId}` : `notice:${notice.noticeId}`;
    const existing = byKey.get(key);
    if (!existing || isNewerOpenNoticeVersion(notice, existing)) {
      byKey.set(key, notice);
    }
  }
  return Array.from(byKey.values());
}

function openNoticeMatchesText(notice: OpenNoticeRecord, text: string): boolean {
  return [
    notice.titleFi,
    notice.titleEn,
    notice.descriptionFi,
    notice.buyer?.name,
    ...(notice.cpvCodes ?? []),
    notice.noticeId,
    notice.procedureId,
  ]
    .filter((value): value is string => !!value)
    .some((value) => value.toLowerCase().includes(text));
}

export interface OpenNoticeQueryOptions {
  categoryId?: string;
  cpvPrefix?: string;
  text?: string;
  sort?: OpenNoticeSort;
  now?: Date;
}

/** Filters to active notices and applies UI query filters/sorting. */
export function filterOpenNotices(
  notices: OpenNoticeRecord[],
  options: OpenNoticeQueryOptions = {},
): OpenNoticeRecord[] {
  const nowMs = (options.now ?? new Date()).getTime();
  const text = options.text?.trim().toLowerCase();
  const category = options.categoryId ? itCategoryById(options.categoryId) : undefined;
  let result = notices.filter((notice) => isOpenNoticeActive(notice, nowMs));

  if (category) {
    result = result.filter(
      (notice) =>
        notice.cpvCategory === category.id ||
        notice.cpvCodes.some((code) => category.cpvPrefixes.some((prefix) => code.startsWith(prefix))),
    );
  }
  if (options.cpvPrefix) {
    const prefix = options.cpvPrefix;
    result = result.filter((notice) => notice.cpvCodes.some((code) => code.startsWith(prefix)));
  }
  if (text) {
    result = result.filter((notice) => openNoticeMatchesText(notice, text));
  }

  const sort = options.sort ?? 'deadline';
  result = [...result].sort((a, b) => {
    if (sort === 'published') {
      return (
        (b.publishedDate ?? '').localeCompare(a.publishedDate ?? '') ||
        a.deadline.localeCompare(b.deadline) ||
        a.noticeId.localeCompare(b.noticeId)
      );
    }
    if (sort === 'value') {
      const aValue = a.estimatedValue ?? Number.NEGATIVE_INFINITY;
      const bValue = b.estimatedValue ?? Number.NEGATIVE_INFINITY;
      if (aValue !== bValue) return bValue - aValue;
      return a.deadline.localeCompare(b.deadline) || a.noticeId.localeCompare(b.noticeId);
    }
    return a.deadline.localeCompare(b.deadline) || a.noticeId.localeCompare(b.noticeId);
  });
  return result;
}
