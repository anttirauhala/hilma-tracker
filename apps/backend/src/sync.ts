import { SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs';
import {
  HILMA_SEARCH_SELECT,
  HilmaApiError,
  matchesCpvPrefixes,
  parseCpvField,
  sha256Hex,
  stableStringify,
  toIsoDate,
  WATCHLIST,
  buildItCpvSearchFilter,
  type NoticeRecord,
  type SearchNotice,
  type SearchResponse,
} from '@hilma/core';
import { numberEnv, requireEnv, stringEnv } from './shared/env';
import { createHilmaClient } from './shared/hilma';
import { batchGetNotices, getSyncState, putNotice, putSyncState } from './shared/notices-repo';

export interface SyncEvent {
  from?: string;
  to?: string;
  lookbackDays?: number;
  maxPages?: number;
}

export interface SyncResult {
  from: string;
  to: string;
  pages: number;
  scanned: number;
  itMatched: number;
  enqueued: number;
  skipped: number;
  nativeCpvFilter: boolean;
  watermarkUpdated: boolean;
  nonEformsSkipped: number;
}

interface Candidate {
  notice: SearchNotice;
  cpvCodes: string[];
  contentHash: string;
}

let sqsClient: SQSClient | undefined;

function getSqsClient(): SQSClient {
  if (!sqsClient) sqsClient = new SQSClient({});
  return sqsClient;
}

function parseDateArg(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function searchNoticeHash(notice: SearchNotice): string {
  return sha256Hex(
    stableStringify({
      noticeId: notice.noticeId,
      eFormsId: notice.eFormsId,
      titleFi: notice.titleFi,
      datePublished: notice.datePublished,
      mainType: notice.mainType,
      cpvCodes: parseCpvField(notice.cpvCodes),
      organisationNameFi: notice.organisationNameFi,
      expirationDate: notice.expirationDate,
      estimatedValue: notice.estimatedValue,
      descriptionFi: notice.descriptionFi,
    }),
  );
}

function buildFilter(fromIso: string, toIso: string, useNativeCpv: boolean): string {
  const parts = [
    `mainType eq '${WATCHLIST.noticeMainType}'`,
    // Only eForms notices can be fetched from the eForms read endpoint.
    'eFormsId ne null',
    `datePublished ge ${fromIso}`,
    `datePublished le ${toIso}`,
  ];
  if (useNativeCpv) {
    parts.push(`(${buildItCpvSearchFilter()})`);
  }
  return parts.join(' and ');
}

function isStaleQueued(notice: NoticeRecord, nowMs: number, staleMs: number): boolean {
  if (notice.status !== 'queued') return false;
  const updated = notice.updatedAt ? Date.parse(notice.updatedAt) : Number.NaN;
  return !Number.isFinite(updated) || nowMs - updated > staleMs;
}

async function runSync(input: SyncEvent): Promise<SyncResult> {
  const queueUrl = requireEnv('INGEST_QUEUE_URL');
  const client = await createHilmaClient();
  const now = new Date();

  const explicitFrom = parseDateArg(input.from);
  const explicitTo = parseDateArg(input.to);
  const state = await getSyncState();
  const overlapHours = numberEnv('SYNC_OVERLAP_HOURS', 48);
  const defaultLookbackDays = numberEnv('SYNC_DEFAULT_LOOKBACK_DAYS', 7);

  let fromDate: Date;
  let toDate: Date;
  if (explicitFrom) {
    fromDate = explicitFrom;
    toDate = explicitTo ?? now;
  } else {
    const base = state?.lastSyncTo
      ? new Date(state.lastSyncTo)
      : new Date(now.getTime() - (input.lookbackDays ?? defaultLookbackDays) * 86_400_000);
    fromDate = new Date(base.getTime() - overlapHours * 3_600_000);
    toDate = now;
  }
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const cpvMode = stringEnv('HILMA_CPV_FILTER', 'native');
  let useNativeCpv = cpvMode === 'native';
  const pageSize = 100;
  const maxPages = Math.max(1, input.maxPages ?? numberEnv('SYNC_MAX_PAGES', 200));

  const candidates: Candidate[] = [];
  let pages = 0;
  let scanned = 0;
  let skip = 0;
  let nonEformsSkipped = 0;

  while (pages < maxPages) {
    let page: SearchResponse;
    try {
      page = await client.searchNotices({
        filter: buildFilter(fromIso, toIso, useNativeCpv),
        orderby: 'datePublished asc',
        select: HILMA_SEARCH_SELECT,
        top: pageSize,
        skip,
        count: true,
      });
    } catch (error) {
      if (useNativeCpv && skip === 0 && error instanceof HilmaApiError && error.status === 400) {
        console.warn(
          'Hilma search ei hyväksynyt CPV-suodatinta, palataan asiakaspään suodatukseen.',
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
      // National non-eForms notices have no eFormsId and cannot be read from the eForms endpoint.
      if (typeof notice.eFormsId !== 'string' || notice.eFormsId.trim().length === 0) {
        nonEformsSkipped += 1;
        continue;
      }
      const cpvCodes = parseCpvField(notice.cpvCodes);
      if (!matchesCpvPrefixes(cpvCodes)) continue;
      candidates.push({ notice, cpvCodes, contentHash: searchNoticeHash(notice) });
    }

    if (items.length < pageSize) break;
    skip += items.length;
    const total = page['@odata.count'];
    if (total !== undefined && skip >= total) break;
  }

  const existingMap = await batchGetNotices(candidates.map((candidate) => String(candidate.notice.noticeId)));
  const nowMs = Date.now();
  const staleQueueMs = 2 * 3_600_000;
  const nowIso = new Date().toISOString();
  const toEnqueue: { noticeId: string; hash: string }[] = [];
  let skipped = 0;

  for (const candidate of candidates) {
    const noticeId = String(candidate.notice.noticeId);
    const existing = existingMap.get(noticeId);
    const unchanged = existing?.contentHash === candidate.contentHash;
    if (unchanged) {
      const shouldSkip =
        existing?.status === 'parsed' ||
        existing?.status === 'skipped' ||
        existing?.status === 'failed' ||
        (existing?.status === 'queued' && !isStaleQueued(existing, nowMs, staleQueueMs));
      if (shouldSkip) {
        skipped += 1;
        continue;
      }
    }

    const record: NoticeRecord = {
      ...existing,
      noticeId,
      eFormsId: candidate.notice.eFormsId ?? existing?.eFormsId,
      procedureId:
        candidate.notice.procedureId != null
          ? String(candidate.notice.procedureId)
          : existing?.procedureId,
      status: 'queued',
      skipReason: undefined,
      contentHash: candidate.contentHash,
      expectedHash: candidate.contentHash,
      titleFi: candidate.notice.titleFi ?? candidate.notice.titleEn ?? existing?.titleFi,
      mainType: candidate.notice.mainType,
      publicationDate: toIsoDate(candidate.notice.datePublished) ?? existing?.publicationDate,
      cpvCodes: candidate.cpvCodes,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    await putNotice(record);
    toEnqueue.push({ noticeId, hash: candidate.contentHash });
  }

  const sqs = getSqsClient();
  let enqueued = 0;
  for (let i = 0; i < toEnqueue.length; i += 10) {
    const batch = toEnqueue.slice(i, i + 10);
    const response = await sqs.send(
      new SendMessageBatchCommand({
        QueueUrl: queueUrl,
        Entries: batch.map((item, index) => ({
          Id: `${i + index}`,
          MessageBody: JSON.stringify(item),
        })),
      }),
    );
    const failed = response.Failed ?? [];
    if (failed.length > 0) {
      for (const failure of failed) {
        const item = batch[Number(failure.Id)];
        if (!item) continue;
        const existing = existingMap.get(item.noticeId);
        await putNotice({
          ...(existing ?? { noticeId: item.noticeId }),
          noticeId: item.noticeId,
          status: 'queued',
          contentHash: item.hash,
          expectedHash: item.hash,
          error: failure.Message,
          updatedAt: new Date().toISOString(),
        });
      }
      throw new Error(
        `SQS SendMessageBatch: ${failed.length} viestiä epäonnistui: ${failed
          .map((failure) => failure.Message)
          .join('; ')}`,
      );
    }
    enqueued += batch.length;
  }

  const watermarkUpdated = !explicitFrom;
  if (watermarkUpdated) {
    const finishedAt = new Date().toISOString();
    await putSyncState({
      key: 'sync',
      lastSyncFrom: fromIso,
      lastSyncTo: toIso,
      lastSuccessfulAt: finishedAt,
      lastScanned: scanned,
      lastEnqueued: enqueued,
      lastItMatched: candidates.length,
      lastError: undefined,
      updatedAt: finishedAt,
    });
  }

  const result: SyncResult = {
    from: fromIso,
    to: toIso,
    pages,
    scanned,
    itMatched: candidates.length,
    enqueued,
    skipped,
    nativeCpvFilter: useNativeCpv,
    watermarkUpdated,
    nonEformsSkipped,
  };
  console.log('Sync valmis', JSON.stringify(result));
  return result;
}

export const handler = async (event: unknown): Promise<SyncResult> => {
  const input = (event && typeof event === 'object' ? event : {}) as SyncEvent;
  try {
    return await runSync(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      const previous = await getSyncState();
      await putSyncState({
        ...(previous ?? { key: 'sync' }),
        key: 'sync',
        lastError: message,
        updatedAt: new Date().toISOString(),
      });
    } catch (stateError) {
      console.error('Sync-tilan tallennus epäonnistui', stateError);
    }
    throw error;
  }
};


