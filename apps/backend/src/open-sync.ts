import {
  HILMA_SEARCH_SELECT,
  HilmaApiError,
  buildOpenNoticeFilter,
  dedupeOpenNotices,
  matchesCpvPrefixes,
  openNoticeRecordFromSearchNotice,
  parseCpvField,
  type OpenNoticeRecord,
  type SearchResponse,
} from '@hilma/core';
import { numberEnv, stringEnv } from './shared/env';
import { createHilmaClient } from './shared/hilma';
import { pruneOpenNotices, putOpenNotices } from './shared/open-notices-repo';

export interface OpenSyncEvent {
  /** Publication date window start (YYYY-MM-DD or ISO). Defaults to lookbackDays ago. */
  from?: string;
  /** Publication date window end (YYYY-MM-DD or ISO). Defaults to now. */
  to?: string;
  /** Publication lookback in days. Defaults to OPEN_SYNC_LOOKBACK_DAYS (365 = 12 kk). */
  lookbackDays?: number;
  maxPages?: number;
  /** Remove stored notices that are no longer in the active set. Defaults true for full runs. */
  prune?: boolean;
}

export interface OpenSyncResult {
  from: string;
  to: string;
  pages: number;
  scanned: number;
  itMatched: number;
  stored: number;
  removed: number;
  nativeCpvFilter: boolean;
  pruned: boolean;
}

function parseDateArg(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Fetches currently open IT procurement notices from Hilma and stores only the
 * active ones. Backfill 12 kk means publication date (datePublished) from
 * 12 months back; expirationDate > now keeps only notices that are still open.
 * No eForms XML is fetched or parsed here.
 */
async function runOpenSync(input: OpenSyncEvent): Promise<OpenSyncResult> {
  const client = await createHilmaClient();
  const now = new Date();
  const explicitFrom = parseDateArg(input.from);
  const explicitTo = parseDateArg(input.to);
  const lookbackDays = Math.max(
    1,
    input.lookbackDays ?? numberEnv('OPEN_SYNC_LOOKBACK_DAYS', 365),
  );

  const fromDate = explicitFrom ?? new Date(now.getTime() - lookbackDays * 86_400_000);
  const toDate = explicitTo ?? now;
  if (fromDate >= toDate) throw new Error('Alkupäivä on loppupäivän jälkeen.');
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const nowIso = now.toISOString();

  const cpvMode = stringEnv('HILMA_CPV_FILTER', 'native');
  let useNativeCpv = cpvMode === 'native';
  const pageSize = 100;
  const maxPages = Math.max(1, input.maxPages ?? numberEnv('OPEN_SYNC_MAX_PAGES', 200));

  const matched: OpenNoticeRecord[] = [];
  let pages = 0;
  let scanned = 0;
  let skip = 0;

  while (pages < maxPages) {
    let page: SearchResponse;
    try {
      page = await client.searchNotices({
        filter: buildOpenNoticeFilter({ fromIso, toIso, nowIso, useNativeCpv }),
        orderby: 'datePublished asc',
        select: HILMA_SEARCH_SELECT,
        top: pageSize,
        skip,
        count: true,
      });
    } catch (error) {
      if (useNativeCpv && skip === 0 && error instanceof HilmaApiError && error.status === 400) {
        console.warn(
          'Hilma search ei hyväksynyt avointen kilpailutusten CPV-suodatinta, palataan asiakaspään suodatukseen.',
          error.message,
        );
        useNativeCpv = false;
        continue;
      }
      throw error;
    }

    const items = page.value ?? [];
    scanned += items.length;
    pages += 1;

    for (const notice of items) {
      if (!notice?.noticeId) continue;
      // Same IT watchlist as award results; native filter is best-effort, always verify client-side.
      if (!matchesCpvPrefixes(parseCpvField(notice.cpvCodes))) continue;
      const record = openNoticeRecordFromSearchNotice(notice, { now });
      if (record) matched.push(record);
    }

    if (items.length < pageSize) break;
    skip += items.length;
    const total = page['@odata.count'];
    if (total !== undefined && skip >= total) break;
  }

  const active = dedupeOpenNotices(matched);
  await putOpenNotices(active);

  const shouldPrune = input.prune ?? !explicitFrom;
  let removed = 0;
  if (shouldPrune) {
    removed = await pruneOpenNotices(new Set(active.map((notice) => notice.noticeId)));
  }

  const result: OpenSyncResult = {
    from: fromIso,
    to: toIso,
    pages,
    scanned,
    itMatched: active.length,
    stored: active.length,
    removed,
    nativeCpvFilter: useNativeCpv,
    pruned: shouldPrune,
  };
  console.log('Avoimien kilpailutusten sync valmis', JSON.stringify(result));
  return result;
}

export const handler = async (event: unknown): Promise<OpenSyncResult> => {
  const input = (event && typeof event === 'object' ? event : {}) as OpenSyncEvent;
  try {
    return await runOpenSync(input);
  } catch (error) {
    console.error('Avoimien kilpailutusten sync epäonnistui', error);
    throw error;
  }
};
