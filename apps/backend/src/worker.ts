import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import {
  HilmaApiError,
  isPrimaryItCpv,
  parseEFormsNotice,
  sha256Hex,
  type NoticeRecord,
} from '@hilma/core';
import { recomputeCompany } from './shared/companies-repo';
import { createHilmaClient } from './shared/hilma';
import { getNotice, putNotice, replaceNoticeAwards } from './shared/notices-repo';
import { saveRawNoticeXml } from './shared/storage';

interface WorkerMessage {
  noticeId: string;
  hash?: string;
}

/** SQS worker: fetches one eForms notice, parses winners and updates aggregates. */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const failures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      await processRecord(record.body);
    } catch (error) {
      console.error('Ilmoituksen käsittely epäonnistui', record.messageId, error);
      failures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures: failures };
};

async function processRecord(rawBody: string): Promise<void> {
  const message = JSON.parse(rawBody) as WorkerMessage;
  const noticeId = String(message.noticeId ?? '');
  if (!noticeId) throw new Error('SQS-viestistä puuttuu noticeId.');

  const existing = (await getNotice(noticeId)) ?? ({ noticeId, status: 'queued' } as NoticeRecord);
  const nowIso = () => new Date().toISOString();

  // Idempotency: duplicate delivery of an already processed, unchanged notice.
  if (
    message.hash &&
    existing.contentHash === message.hash &&
    (existing.status === 'parsed' || existing.status === 'skipped')
  ) {
    return;
  }

  const client = await createHilmaClient();
  let xml: string;
  try {
    const fetched = await client.getNoticeXml(noticeId);
    xml = fetched.xml;
  } catch (error) {
    if (error instanceof HilmaApiError && (error.status === 404 || error.status === 422)) {
      const timestamp = nowIso();
      await putNotice({
        ...existing,
        status: 'skipped',
        skipReason: error.status === 404 ? 'notice-not-found' : 'no-eform-xml',
        expectedHash: message.hash,
        error: error.message,
        processedAt: timestamp,
        updatedAt: timestamp,
      });
      return;
    }
    throw error; // retryable: let SQS retry, eventually DLQ
  }

  const parsedAt = nowIso();
  let parsed;
  try {
    parsed = parseEFormsNotice(xml, {
      noticeId,
      eFormsId: existing.eFormsId,
      procedureId: existing.procedureId,
      publicationDate: existing.publicationDate,
      searchTitle: existing.titleFi,
      parsedAt,
    });
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    await putNotice({
      ...existing,
      status: 'failed',
      error: messageText,
      expectedHash: message.hash,
      processedAt: parsedAt,
      updatedAt: parsedAt,
    });
    console.warn(`Ilmoituksen ${noticeId} parsinta epäonnistui`, messageText);
    return;
  }

  let rawS3Key = existing.rawS3Key;
  try {
    rawS3Key = await saveRawNoticeXml(noticeId, xml);
  } catch (error) {
    console.warn(`Raaka-XML:n tallennus S3:een epäonnistui (${noticeId})`, error);
  }

  const xmlHash = sha256Hex(xml);
  const allCpvCodes = Array.from(
    new Set([
      ...parsed.lots.flatMap((lot) => lot.cpvCodes),
      ...parsed.awards.flatMap((award) => award.cpvCodes),
    ]),
  );
  const itRelevant = parsed.lots.some((lot) => isPrimaryItCpv(lot.mainCpv));
  const lotMainCpv = new Map(parsed.lots.map((lot) => [lot.lotId, lot.mainCpv]));
  const awardsToStore = parsed.awards.filter((award) =>
    isPrimaryItCpv(lotMainCpv.get(award.lotId)),
  );

  let affectedCompanyIds: string[];
  let currentCompanyIds: string[] = [];

  if (itRelevant) {
    const stored = awardsToStore.map((award) => ({ ...award, rawS3Key }));
    const result = await replaceNoticeAwards(noticeId, stored);
    affectedCompanyIds = result.affectedCompanyIds;
    currentCompanyIds = result.currentCompanyIds;
  } else {
    // Notice is not IT-relevant after parsing: remove any previously stored awards.
    const result = await replaceNoticeAwards(noticeId, []);
    affectedCompanyIds = result.affectedCompanyIds;
  }

  const currentAwardCounts = new Map<string, number>();
  for (const award of awardsToStore) {
    currentAwardCounts.set(award.companyId, (currentAwardCounts.get(award.companyId) ?? 0) + 1);
  }

  for (const companyId of affectedCompanyIds) {
    await recomputeCompany(companyId, {
      expectedNoticeId: noticeId,
      expectedNoticeAwardCount: currentAwardCounts.get(companyId),
    });
  }

  await putNotice({
    ...existing,
    eFormsId: existing.eFormsId ?? parsed.eFormsId,
    procedureId: existing.procedureId ?? parsed.procedureId,
    status: itRelevant ? 'parsed' : 'skipped',
    skipReason: itRelevant ? undefined : 'not-it-cpv',
    xmlHash,
    parserVersion: parsed.parserVersion,
    rawS3Key,
    titleFi: parsed.title ?? existing.titleFi,
    buyerName: parsed.buyer?.name ?? existing.buyerName,
    publicationDate: parsed.issueDate ?? existing.publicationDate,
    cpvCodes: allCpvCodes,
    itRelevant,
    awardCount: awardsToStore.length,
    companyIds: currentCompanyIds,
    warnings: parsed.warnings.length > 0 ? parsed.warnings.slice(0, 10) : undefined,
    error: undefined,
    expectedHash: message.hash ?? existing.expectedHash,
    processedAt: parsedAt,
    updatedAt: nowIso(),
  });
}
