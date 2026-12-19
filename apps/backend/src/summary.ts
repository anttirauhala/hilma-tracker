import {
  buildCompanyFacts,
  buildSummaryInputHash,
  fallbackSummaryFi,
  SUMMARY_PROMPT_VERSION,
  type CompanyRecord,
} from '@hilma/core';
import { generateCompanySummary } from './shared/bedrock';
import { fetchAllCompanyAwards, putCompany, queryDueCompanies } from './shared/companies-repo';
import { numberEnv, stringEnv } from './shared/env';

const MAX_ATTEMPTS = 3;

export interface SummaryResult {
  due: number;
  generated: number;
  skippedUnchanged: number;
  fallback: number;
  retryLater: number;
  errors: number;
}

/**
 * Generates AI summaries for companies whose award data changed (summaryDue).
 * The Bedrock model is configured with BEDROCK_MODEL_ID.
 */
export const handler = async (): Promise<SummaryResult> => {
  const batchSize = numberEnv('SUMMARY_BATCH_SIZE', 20);
  const concurrency = Math.min(8, Math.max(1, numberEnv('SUMMARY_CONCURRENCY', 4)));
  const modelId = stringEnv('BEDROCK_MODEL_ID', 'eu.amazon.nova-lite-v1:0');
  const due = await queryDueCompanies(batchSize);
  const result: SummaryResult = {
    due: due.length,
    generated: 0,
    skippedUnchanged: 0,
    fallback: 0,
    retryLater: 0,
    errors: 0,
  };

  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, due.length) }, async () => {
    while (nextIndex < due.length) {
      const company = due[nextIndex];
      nextIndex += 1;
      try {
        await processCompany(company, modelId, result);
      } catch (error) {
        console.error(`Yhteenvedon käsittely epäonnistui yritykselle ${company.companyId}`, error);
        result.errors += 1;
      }
    }
  });
  await Promise.all(workers);

  console.log('Yhteenvetoajo valmis', JSON.stringify(result));
  return result;
};

async function processCompany(company: CompanyRecord, modelId: string, result: SummaryResult): Promise<void> {
  const awards = await fetchAllCompanyAwards(company.companyId, 500);
  const now = new Date();
  const nowIso = now.toISOString();
  const facts = buildCompanyFacts(company, awards, now);
  const inputHash = buildSummaryInputHash(facts);

  if (company.summaryFi && company.summaryInputHash === inputHash && !company.summaryFallback) {
    await putCompany({
      ...company,
      summaryDue: false,
      summaryDueKey: undefined,
      updatedAt: nowIso,
    });
    result.skippedUnchanged += 1;
    return;
  }

  let summaryText: string | undefined;
  let fallback = false;
  let attempts = company.summaryAttempts ?? 0;

  try {
    summaryText = await generateCompanySummary(modelId, facts);
    attempts = 0;
  } catch (error) {
    console.error(`Bedrock-yhteenveto epäonnistui yritykselle ${company.companyId}`, error);
    attempts += 1;
    if (attempts >= MAX_ATTEMPTS) {
      summaryText = fallbackSummaryFi(facts);
      fallback = true;
    }
  }

  if (!summaryText) {
    await putCompany({
      ...company,
      summaryAttempts: attempts,
      summaryDue: true,
      summaryDueKey: 'DUE',
      updatedAt: nowIso,
    });
    result.retryLater += 1;
    return;
  }

  await putCompany({
    ...company,
    summaryFi: summaryText,
    summaryGeneratedAt: nowIso,
    summaryModelId: fallback ? 'fallback' : modelId,
    summaryPromptVersion: SUMMARY_PROMPT_VERSION,
    summaryInputHash: inputHash,
    summaryFallback: fallback,
    summaryAttempts: 0,
    summaryDue: false,
    summaryDueKey: undefined,
    updatedAt: nowIso,
  });
  result.generated += 1;
  if (fallback) result.fallback += 1;
}
