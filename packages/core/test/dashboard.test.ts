import { describe, expect, it } from 'vitest';
import { buildDashboard, dashboardWindowStart } from '../src/dashboard';
import type { AwardRecord } from '../src/types';

const NOW = new Date('2026-12-15T10:00:00.000Z');

function award(overrides: Partial<AwardRecord>): AwardRecord {
  return {
    noticeId: '1',
    awardKey: 'k',
    lotId: 'LOT-0001',
    lotResultId: 'RES-0001',
    cpvCodes: ['72200000'],
    companyId: 'fi:1111111-1',
    company: { companyId: 'fi:1111111-1', name: 'Alpha Oy' },
    sourceUrl: 'https://example.fi/notice/1',
    parserVersion: '1.0.0',
    parsedAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

const awards: AwardRecord[] = [
  // Dec 2026 (recent)
  award({
    noticeId: '1',
    awardKey: 'a',
    publicationDate: '2026-12-10',
    value: { amount: 300000, currency: 'EUR' },
    companyId: 'fi:1111111-1',
    company: { companyId: 'fi:1111111-1', name: 'Alpha Oy' },
    buyer: { name: 'Helsingin kaupunki' },
    cpvCodes: ['72200000'],
  }),
  award({
    noticeId: '2',
    awardKey: 'a',
    publicationDate: '2026-12-01',
    value: { amount: 100000, currency: 'EUR' },
    companyId: 'fi:2222222-2',
    company: { companyId: 'fi:2222222-2', name: 'Beta Oy' },
    buyer: { name: 'Helsingin kaupunki' },
    cpvCodes: ['72200000'],
  }),
  award({
    noticeId: '6',
    awardKey: 'a',
    publicationDate: '2026-12-05',
    value: { amount: 5000, currency: 'SEK' },
    companyId: 'fi:4444444-4',
    company: { companyId: 'fi:4444444-4', name: 'Delta AB' },
    buyer: { name: 'Ruotsin virasto' },
    cpvCodes: ['64200000'],
  }),
  // Nov 2026: one within 30 days, two outside
  award({
    noticeId: '7',
    awardKey: 'a',
    publicationDate: '2026-11-20',
    value: { amount: 25000, currency: 'EUR' },
    companyId: 'fi:5555555-5',
    company: { companyId: 'fi:5555555-5', name: 'Echo Oy' },
    buyer: { name: 'Valtio' },
    cpvCodes: ['72200000'],
  }),
  award({
    noticeId: '3',
    awardKey: 'a',
    publicationDate: '2026-11-05',
    value: { amount: 200000, currency: 'EUR' },
    companyId: 'fi:1111111-1',
    company: { companyId: 'fi:1111111-1', name: 'Alpha Oy' },
    buyer: { name: 'Valtio' },
    cpvCodes: ['30200000'],
  }),
  award({
    noticeId: '8',
    awardKey: 'a',
    publicationDate: '2026-11-10',
    value: { amount: 100000, currency: 'EUR' },
    companyId: 'fi:3333333-3',
    company: { companyId: 'fi:3333333-3', name: 'Gamma Oy' },
    buyer: { name: 'Valtio' },
    cpvCodes: ['72200000'],
  }),
  // Jan 2026 (inside the 12-month window)
  award({
    noticeId: '4',
    awardKey: 'a',
    publicationDate: '2026-01-20',
    value: { amount: 50000, currency: 'EUR' },
    companyId: 'fi:3333333-3',
    company: { companyId: 'fi:3333333-3', name: 'Gamma Oy' },
    buyer: { name: 'Valtio' },
    cpvCodes: ['48200000'],
  }),
  // Dec 2025 (outside the 12-month window)
  award({
    noticeId: '5',
    awardKey: 'a',
    publicationDate: '2025-12-31',
    value: { amount: 999999, currency: 'EUR' },
    companyId: 'fi:9999999-9',
    company: { companyId: 'fi:9999999-9', name: 'Old Oy' },
    buyer: { name: 'Vanha ostaja' },
    cpvCodes: ['72200000'],
  }),
];

describe('buildDashboard', () => {
  it('computes the window start for 12 calendar months', () => {
    expect(dashboardWindowStart(NOW)).toBe('2026-01-01');
    expect(dashboardWindowStart(NOW, 3)).toBe('2026-10-01');
  });

  it('builds 12 monthly buckets ending with the current month', () => {
    const result = buildDashboard(awards, { now: NOW });
    expect(result.windowMonths).toBe(12);
    expect(result.monthly).toHaveLength(12);
    expect(result.monthly[0].month).toBe('2026-01');
    expect(result.monthly[0].labelFi).toBe('tammi 2026');
    expect(result.monthly[11].month).toBe('2026-12');
    expect(result.monthly[11].labelFi).toBe('joulu 2026');

    const december = result.monthly[11];
    expect(december.totalValueEur).toBe(400000);
    expect(december.awardCount).toBe(3);
    expect(december.companyCount).toBe(3);

    const november = result.monthly[10];
    expect(november.totalValueEur).toBe(325000);
    expect(november.awardCount).toBe(3);

    const january = result.monthly[0];
    expect(january.totalValueEur).toBe(50000);
    expect(january.awardCount).toBe(1);

    // Empty months stay at zero.
    expect(result.monthly[1]).toMatchObject({ month: '2026-02', totalValueEur: 0, awardCount: 0 });
  });

  it('excludes awards outside the window and non-EUR values from EUR totals', () => {
    const result = buildDashboard(awards, { now: NOW });
    expect(result.totals).toMatchObject({
      totalValueEur: 775000,
      valuedAwardCount: 6,
      averageValueEur: 129167,
      awardCount: 7,
      companyCount: 5,
      buyerCount: 3,
    });
    expect(result.totals.recent30d).toEqual({
      awardCount: 4,
      totalValueEur: 425000,
      companyCount: 4,
    });
  });

  it('aggregates categories, top buyers and top companies', () => {
    const result = buildDashboard(awards, { now: NOW });
    expect(result.categories.map((category) => category.id)).toEqual([
      'it-services',
      'hardware',
      'software',
      'telecom-services',
    ]);
    expect(result.categories[0]).toMatchObject({
      labelFi: 'IT-palvelut',
      totalValueEur: 525000,
      awardCount: 4,
    });
    expect(result.categories[3]).toMatchObject({ totalValueEur: 0, awardCount: 1 });

    expect(result.topBuyers.map((buyer) => buyer.name)).toEqual([
      'Helsingin kaupunki',
      'Valtio',
      'Ruotsin virasto',
    ]);
    expect(result.topBuyers[1]).toMatchObject({ totalValueEur: 375000, awardCount: 4 });

    expect(result.topCompanies.map((company) => company.name)).toEqual([
      'Alpha Oy',
      'Gamma Oy',
      'Beta Oy',
      'Echo Oy',
      'Delta AB',
    ]);
    expect(result.topCompanies[0]).toMatchObject({
      companyId: 'fi:1111111-1',
      totalValueEur: 500000,
      awardCount: 2,
    });
  });

  it('returns recent awards from the last 30 days, newest first and limited', () => {
    const result = buildDashboard(awards, { now: NOW });
    expect(result.recentAwards.map((item) => item.noticeId)).toEqual(['1', '6', '2', '7']);

    const limited = buildDashboard(awards, { now: NOW, recentAwardLimit: 2 });
    expect(limited.recentAwards.map((item) => item.noticeId)).toEqual(['1', '6']);
    // Totals still cover all 30-day awards, not just the limited list.
    expect(limited.totals.recent30d.awardCount).toBe(4);
  });

  it('respects custom top and window limits', () => {
    const result = buildDashboard(awards, { now: NOW, topLimit: 2, windowMonths: 3 });
    expect(result.windowMonths).toBe(3);
    expect(result.monthly.map((item) => item.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(result.topBuyers).toHaveLength(2);
    expect(result.topCompanies).toHaveLength(2);
    expect(result.totals.totalValueEur).toBe(725000);
    expect(result.totals.awardCount).toBe(6);
  });

  it('limits top buyers and companies to 20 by default', () => {
    const many = Array.from({ length: 25 }, (_, index) => {
      const companyId = `fi:${String(index + 1).padStart(7, '0')}-${index + 1}`;
      return award({
        noticeId: String(100 + index),
        awardKey: 'a',
        publicationDate: '2026-12-01',
        value: { amount: (25 - index) * 1000, currency: 'EUR' },
        companyId,
        company: { companyId, name: `Company ${index + 1} Oy` },
        buyer: { name: `Buyer ${index + 1}` },
        cpvCodes: ['72200000'],
      });
    });

    const result = buildDashboard(many, { now: NOW });
    expect(result.topBuyers).toHaveLength(20);
    expect(result.topCompanies).toHaveLength(20);
    expect(result.topBuyers[0].name).toBe('Buyer 1');
    expect(result.topBuyers[19].name).toBe('Buyer 20');
    expect(result.topCompanies[0].name).toBe('Company 1 Oy');
    expect(result.topCompanies[19].name).toBe('Company 20 Oy');
    expect(result.totals.buyerCount).toBe(25);
    expect(result.totals.companyCount).toBe(25);
  });

  it('handles empty input', () => {
    const result = buildDashboard([], { now: NOW });
    expect(result.monthly).toHaveLength(12);
    expect(result.monthly.every((item) => item.totalValueEur === 0 && item.awardCount === 0)).toBe(true);
    expect(result.totals).toMatchObject({
      totalValueEur: 0,
      awardCount: 0,
      companyCount: 0,
      buyerCount: 0,
      averageValueEur: 0,
    });
    expect(result.categories).toEqual([]);
    expect(result.topBuyers).toEqual([]);
    expect(result.topCompanies).toEqual([]);
    expect(result.recentAwards).toEqual([]);
  });
});
