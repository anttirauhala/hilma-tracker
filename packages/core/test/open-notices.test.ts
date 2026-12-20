import { describe, expect, it } from 'vitest';
import {
  buildOpenNoticeFilter,
  dedupeOpenNotices,
  filterOpenNotices,
  openNoticeRecordFromSearchNotice,
} from '../src/open-notices';
import type { OpenNoticeRecord, SearchNotice } from '../src/types';

const NOW = new Date('2026-12-20T12:00:00Z');

function searchNotice(overrides: Partial<SearchNotice> = {}): SearchNotice {
  return {
    noticeId: 1001,
    titleFi: 'IT-järjestelmän kehitys',
    organisationNameFi: 'Testi Oy',
    organisationNationalRegistrationNumber: '1234567-8',
    cpvCodes: '72000000',
    datePublished: '2026-12-01T08:00:00Z',
    expirationDate: '2027-01-15T10:00:00Z',
    eFormsId: 'uuid-1001',
    procedureId: 777,
    mainType: 'ContractNotices',
    isPlan: false,
    isCancelled: false,
    estimatedValue: 100_000,
    currency: 'EUR',
    ...overrides,
  };
}

function openNotice(overrides: Partial<OpenNoticeRecord> = {}): OpenNoticeRecord {
  return {
    noticeId: '1001',
    procedureId: '777',
    eFormsId: 'uuid-1001',
    titleFi: 'IT-järjestelmän kehitys',
    buyer: { name: 'Testi Oy', businessId: '1234567-8', normalizedBusinessId: '1234567-8' },
    cpvCodes: ['72000000'],
    cpvCategory: 'it-services',
    publishedDate: '2026-12-01',
    deadline: '2027-01-15T10:00:00.000Z',
    deadlineDate: '2027-01-15',
    estimatedValue: 100_000,
    sourceUrl: 'https://www.hankintailmoitukset.fi/fi/public/procedure/777/enotice/1001',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

describe('open notices', () => {
  it('builds a filter for currently open ContractNotices with publication window', () => {
    const filter = buildOpenNoticeFilter({
      fromIso: '2025-12-20T12:00:00.000Z',
      toIso: '2026-12-20T12:00:00.000Z',
      nowIso: '2026-12-20T12:00:00.000Z',
      useNativeCpv: true,
    });

    expect(filter).toContain("mainType eq 'ContractNotices'");
    expect(filter).toContain('eFormsId ne null');
    expect(filter).toContain('isPlan eq false');
    expect(filter).toContain('isCancelled eq false');
    expect(filter).toContain('datePublished ge 2025-12-20T12:00:00.000Z');
    expect(filter).toContain('datePublished le 2026-12-20T12:00:00.000Z');
    expect(filter).toContain('expirationDate gt 2026-12-20T12:00:00.000Z');
    expect(filter).toContain("search.ismatch('72*','cpvCodes','full','any')");
    expect(filter).not.toContain('PlanNotices');
    expect(filter).not.toContain('ContractAwardNotices');
  });

  it('omits the native CPV clause when requested', () => {
    const filter = buildOpenNoticeFilter({
      fromIso: '2025-12-20T12:00:00.000Z',
      toIso: '2026-12-20T12:00:00.000Z',
      nowIso: '2026-12-20T12:00:00.000Z',
      useNativeCpv: false,
    });
    expect(filter).not.toContain('search.ismatch');
  });

  it('maps an active IT search hit to an open-notice record', () => {
    const record = openNoticeRecordFromSearchNotice(searchNotice(), { now: NOW });
    expect(record).toMatchObject({
      noticeId: '1001',
      procedureId: '777',
      eFormsId: 'uuid-1001',
      titleFi: 'IT-järjestelmän kehitys',
      cpvCodes: ['72000000'],
      cpvCategory: 'it-services',
      publishedDate: '2026-12-01',
      deadline: '2027-01-15T10:00:00.000Z',
      deadlineDate: '2027-01-15',
      estimatedValue: 100_000,
      currency: 'EUR',
      feedKey: 'open',
      feedSort: '2027-01-15T10:00:00.000Z#1001',
      sourceUrl: 'https://www.hankintailmoitukset.fi/fi/public/procedure/777/enotice/1001',
    });
    expect(record?.buyer).toEqual({
      name: 'Testi Oy',
      businessId: '1234567-8',
      normalizedBusinessId: '1234567-8',
    });
  });

  it('rejects closed, cancelled, planned, non-eForms and non-IT notices', () => {
    expect(
      openNoticeRecordFromSearchNotice(
        searchNotice({ expirationDate: '2026-12-20T11:59:59Z' }),
        { now: NOW },
      ),
    ).toBeUndefined();
    expect(
      openNoticeRecordFromSearchNotice(searchNotice({ isCancelled: true }), { now: NOW }),
    ).toBeUndefined();
    expect(
      openNoticeRecordFromSearchNotice(searchNotice({ isPlan: true }), { now: NOW }),
    ).toBeUndefined();
    expect(
      openNoticeRecordFromSearchNotice(searchNotice({ eFormsId: undefined }), { now: NOW }),
    ).toBeUndefined();
    expect(
      openNoticeRecordFromSearchNotice(searchNotice({ cpvCodes: '45000000' }), { now: NOW }),
    ).toBeUndefined();
    expect(
      openNoticeRecordFromSearchNotice(searchNotice({ mainType: 'ContractAwardNotices' }), {
        now: NOW,
      }),
    ).toBeUndefined();
  });

  it('deduplicates by procedureId and keeps the latest notice version', () => {
    const original = openNotice({ noticeId: '1001', publishedDate: '2026-12-01' });
    const corrigendum = openNotice({
      noticeId: '2002',
      publishedDate: '2026-12-10',
      deadline: '2027-02-01T10:00:00.000Z',
    });
    const other = openNotice({ noticeId: '3003', procedureId: '888' });
    const result = dedupeOpenNotices([original, corrigendum, other]);
    expect(result).toHaveLength(2);
    expect(result.map((notice) => notice.noticeId).sort()).toEqual(['2002', '3003']);
  });

  it('filters active notices by category/cpv/text and sorts by deadline or value', () => {
    const soon = openNotice({
      noticeId: '1',
      deadline: '2027-01-01T10:00:00.000Z',
      estimatedValue: 10_000,
    });
    const later = openNotice({
      noticeId: '2',
      procedureId: '777',
      deadline: '2027-03-01T10:00:00.000Z',
      cpvCodes: ['48000000'],
      cpvCategory: 'software',
      titleFi: 'Ohjelmistolisenssit',
      estimatedValue: 200_000,
    });
    const expired = openNotice({
      noticeId: '3',
      procedureId: '999',
      deadline: '2026-12-19T10:00:00.000Z',
    });

    const all = filterOpenNotices([later, expired, soon], { now: NOW });
    expect(all.map((notice) => notice.noticeId)).toEqual(['1', '2']);

    const software = filterOpenNotices([later, soon], { now: NOW, categoryId: 'software' });
    expect(software.map((notice) => notice.noticeId)).toEqual(['2']);

    const cpv = filterOpenNotices([later, soon], { now: NOW, cpvPrefix: '48' });
    expect(cpv.map((notice) => notice.noticeId)).toEqual(['2']);

    const text = filterOpenNotices([later, soon], { now: NOW, text: 'ohjelmisto' });
    expect(text.map((notice) => notice.noticeId)).toEqual(['2']);

    const byValue = filterOpenNotices([soon, later], { now: NOW, sort: 'value' });
    expect(byValue.map((notice) => notice.noticeId)).toEqual(['2', '1']);
  });
});
