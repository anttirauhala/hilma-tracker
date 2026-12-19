import { describe, expect, it } from 'vitest';
import {
  buildCompanyFacts,
  buildSummaryInputHash,
  fallbackSummaryFi,
  SUMMARY_PROMPT_VERSION,
} from '../src/summary/facts';
import { buildSummaryUserPrompt, SUMMARY_SYSTEM_PROMPT } from '../src/summary/prompt';
import type { AwardRecord, CompanyRecord } from '../src/types';

const company: CompanyRecord = {
  companyId: 'fi:1234567-8',
  name: 'Malliohjelmisto Oy',
  businessId: '1234567-8',
  normalizedBusinessId: '1234567-8',
  nameSearch: 'malliohjelmisto oy',
  winCount: 2,
  winCount12m: 1,
  totalValue12mEur: 0,
  totalValue12mCurrency: 'EUR',
};

function award(overrides: Partial<AwardRecord>): AwardRecord {
  return {
    noticeId: '1',
    awardKey: 'k',
    lotId: 'LOT-0001',
    lotResultId: 'RES-0001',
    cpvCodes: ['72200000'],
    companyId: company.companyId,
    company: { companyId: company.companyId, name: company.name },
    sourceUrl: 'https://example.fi/notice/1',
    parserVersion: '1.0.0',
    parsedAt: '2026-11-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('summary facts', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const awards = [
    award({
      noticeId: '1',
      awardKey: 'a',
      publicationDate: '2026-11-02',
      buyer: { name: 'Helsingin kaupunki' },
      value: { amount: 120000, currency: 'EUR' },
      lotTitle: 'Ohjelmistokehitys',
    }),
    award({
      noticeId: '2',
      awardKey: 'b',
      publicationDate: '2025-01-10',
      buyer: { name: 'Valtio' },
      value: { amount: 50000, currency: 'EUR' },
    }),
    award({
      noticeId: '3',
      awardKey: 'c',
      publicationDate: '2026-10-01',
      buyer: { name: 'Helsingin kaupunki' },
      value: { amount: 1000, currency: 'SEK' },
      cpvCodes: ['30200000'],
      lotTitle: 'Työasemat',
    }),
  ];

  it('builds facts for the last 12 months', () => {
    const facts = buildCompanyFacts(company, awards, now);
    expect(facts.winCountWindow).toBe(2);
    expect(facts.winCountTotal).toBe(2);
    expect(facts.totalValueWindowEur).toBe(120000);
    expect(facts.otherCurrencies).toEqual(['SEK']);
    expect(facts.lastWinAt).toBe('2026-11-02');
    expect(facts.firstWinAt).toBe('2025-01-10');
    expect(facts.buyersTop[0]).toEqual({ name: 'Helsingin kaupunki', count: 2 });
    expect(facts.categoriesTop.map((category) => category.id)).toEqual(['it-services', 'hardware']);
    expect(facts.generatedFor).toBe('2026-12-01');
    expect(facts.awards).toHaveLength(2);
    expect(facts.awards[0].title).toBe('Ohjelmistokehitys');
    expect(facts.dataNotes.join(' ')).toContain('SEK');
  });

  it('builds a prompt from facts', () => {
    const facts = buildCompanyFacts(company, awards, now);
    const prompt = buildSummaryUserPrompt(facts);
    expect(prompt).toContain('Malliohjelmisto Oy');
    expect(prompt).toContain('Ohjelmistokehitys');
    expect(prompt).toContain('Helsingin kaupunki');
    expect(SUMMARY_SYSTEM_PROMPT.length).toBeGreaterThan(50);
    expect(SUMMARY_PROMPT_VERSION).toBe('1.0.0');
  });

  it('hashes facts deterministically and ignores generatedFor', () => {
    const facts = buildCompanyFacts(company, awards, now);
    const hash = buildSummaryInputHash(facts);
    expect(hash).toHaveLength(64);
    const sameDataNextDay = buildCompanyFacts(company, awards, new Date('2026-12-02T00:00:00Z'));
    expect(buildSummaryInputHash(sameDataNextDay)).toBe(hash);
  });

  it('produces a deterministic fallback summary', () => {
    const facts = buildCompanyFacts(company, awards, now);
    const text = fallbackSummaryFi(facts);
    expect(text).toContain('Malliohjelmisto Oy');
    expect(text).toContain('2 julkista kilpailutusta');
    expect(text).toContain('Helsingin kaupunki');
  });
});
