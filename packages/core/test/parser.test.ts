import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildNoticeSourceUrl, parseEFormsNotice, PARSER_VERSION } from '../src/eforms/parser';

const xml = readFileSync(new URL('./fixtures/award-notice.xml', import.meta.url), 'utf8');
const parsed = parseEFormsNotice(xml, {
  noticeId: '999001',
  eFormsId: '2026-123456',
  procedureId: 'P-1',
  parsedAt: '2026-11-07T00:00:00.000Z',
});

describe('parseEFormsNotice', () => {
  it('parses notice metadata', () => {
    expect(parsed.noticeId).toBe('999001');
    expect(parsed.noticeNumber).toBe('2026-123456');
    expect(parsed.noticeType).toBe('can-standard');
    expect(parsed.version).toBe('01');
    expect(parsed.issueDate).toBe('2026-11-06');
    expect(parsed.title).toBe('Ohjelmistokehityspalvelut');
    expect(parsed.titles?.sv).toBe('Programvaruutvecklingstjänster');
    expect(parsed.buyer?.name).toBe('Helsingin kaupunki');
    expect(parsed.buyer?.normalizedBusinessId).toBe('0201256-6');
    expect(parsed.parserVersion).toBe(PARSER_VERSION);
    expect(parsed.lots).toHaveLength(3);
    expect(parsed.lots.find((lot) => lot.lotId === 'LOT-0001')?.mainCpv).toBe('72200000');
  });

  it('resolves winners through LotResult -> LotTender -> TenderingParty -> Tenderer -> Organization', () => {
    expect(parsed.awards).toHaveLength(3);
    const lead = parsed.awards.find((award) => award.awardKey === 'RES-0001#ORG-0002');
    expect(lead).toBeDefined();
    expect(lead?.companyId).toBe('fi:1234567-8');
    expect(lead?.company.name).toBe('Malliohjelmisto Oy');
    expect(lead?.company.role).toBe('lead');
    expect(lead?.value).toEqual({ amount: 120000, currency: 'EUR' });
    expect(lead?.cpvCodes).toEqual(['72200000', '72000000']);
    expect(lead?.cpvCategory).toBe('it-services');
    expect(lead?.lotId).toBe('LOT-0001');
    expect(lead?.lotTitle).toBe('Ohjelmistokehityspalvelut');
    expect(lead?.buyer?.name).toBe('Helsingin kaupunki');
    expect(lead?.publicationDate).toBe('2026-11-06');
    expect(lead?.awardDate).toBe('2026-11-02');
    expect(lead?.noticeTotalValue).toEqual({ amount: 150000, currency: 'EUR' });
    expect(lead?.contract).toMatchObject({
      id: 'CON-0001',
      referenceId: 'HEL-2026-001',
      framework: true,
      conclusionDate: '2026-11-05',
    });
    expect(lead?.sourceUrl).toBe(
      'https://www.hankintailmoitukset.fi/fi/public/procedure/P-1/enotice/999001',
    );
    expect(lead?.coWinners?.map((party) => party.role)).toEqual(['lead', 'member']);
  });

  it('uses member role for consortium partners', () => {
    const member = parsed.awards.find((award) => award.awardKey === 'RES-0001#ORG-0003');
    expect(member?.companyId).toBe('fi:2345678-9');
    expect(member?.company.role).toBe('member');
  });

  it('handles foreign business ids and lots without contracts', () => {
    const foreign = parsed.awards.find((award) => award.awardKey === 'RES-0002#ORG-0004');
    expect(foreign?.companyId).toBe('org:se556123456701');
    expect(foreign?.cpvCategory).toBe('hardware');
    expect(foreign?.value).toEqual({ amount: 30000, currency: 'EUR' });
    expect(foreign?.contract).toBeUndefined();
    expect(foreign?.lotTitle).toBe('Työasemat');
    expect(foreign?.company.country).toBe('SWE');
    expect(foreign?.coWinners).toHaveLength(1);
  });

  it('skips lot results without a winner', () => {
    expect(parsed.awards.some((award) => award.lotResultId === 'RES-0003')).toBe(false);
  });

  it('includes lot metadata', () => {
    const lot = parsed.lots.find((item) => item.lotId === 'LOT-0001');
    expect(lot?.procurementType).toBe('services');
    expect(lot?.nuts).toEqual(['FI1B1']);
  });

  it('throws on non-eForms XML', () => {
    expect(() => parseEFormsNotice('<html><body>nope</body></html>', { noticeId: '1' })).toThrow();
  });
});


describe('parseEFormsNotice (real Hilma notice 201327)', () => {
  const realXml = readFileSync(new URL('./fixtures/real-award-it.xml', import.meta.url), 'utf8');
  const real = parseEFormsNotice(realXml, {
    noticeId: '201327',
    eFormsId: '73b8f211-4556-41af-8cfd-14dc47393413',
    procedureId: '19399',
    parsedAt: '2026-12-19T00:00:00.000Z',
  });

  it('parses metadata and buyer', () => {
    expect(real.noticeNumber).toBe('73b8f211-4556-41af-8cfd-14dc47393413');
    expect(real.noticeType).toBe('can-standard');
    expect(real.buyer?.name).toBe('Finnish National Agency for Education');
    expect(real.buyer?.normalizedBusinessId).toBe('2769790-1');
    expect(real.warnings).toEqual([]);
  });

  it('parses all nine winners of a DPS award notice', () => {
    expect(real.awards).toHaveLength(9);
    const cce = real.awards.find((award) => award.awardKey === 'RES-0001#ORG-0003');
    expect(cce?.companyId).toBe('fi:2554931-5');
    expect(cce?.company.name).toBe('CCE Finland Oy');
    expect(cce?.value).toEqual({ amount: 255000, currency: 'EUR' });
    expect(cce?.cpvCodes).toContain('72212931');
    expect(cce?.lotId).toBe('LOT-0000');
    expect(cce?.awardDate).toBe('2026-11-05');
    expect(cce?.contract).toMatchObject({
      id: 'CON-0001',
      referenceId: 'OPH-5440-2026',
      conclusionDate: '2026-12-02',
    });
    expect(cce?.sourceUrl).toBe(
      'https://www.hankintailmoitukset.fi/fi/public/procedure/19399/enotice/201327',
    );
    const foreign = real.awards.find((award) => award.company.name === 'Martino Rubal Maseda S.L.');
    expect(foreign?.companyId).toBe('org:b26611624');
  });

  it('falls back to the notice number for eForms id and to search url without procedureId', () => {
    const withoutOptions = parseEFormsNotice(realXml, { noticeId: '201327' });
    expect(withoutOptions.eFormsId).toBe('73b8f211-4556-41af-8cfd-14dc47393413');
    expect(withoutOptions.awards[0]?.sourceUrl).toBe(
      'https://www.hankintailmoitukset.fi/fi/search?q=73b8f211-4556-41af-8cfd-14dc47393413',
    );
  });

  it('builds working Hilma source urls', () => {
    expect(buildNoticeSourceUrl({ noticeId: '201327', procedureId: '19399' })).toBe(
      'https://www.hankintailmoitukset.fi/fi/public/procedure/19399/enotice/201327',
    );
    expect(buildNoticeSourceUrl({ noticeId: 42, procedureId: 7, eFormsId: 'uuid' })).toBe(
      'https://www.hankintailmoitukset.fi/fi/public/procedure/7/enotice/42',
    );
    expect(buildNoticeSourceUrl({ noticeId: '42', eFormsId: 'abc-123' })).toBe(
      'https://www.hankintailmoitukset.fi/fi/search?q=abc-123',
    );
  });
});

describe('parseEFormsNotice (real framework notice 200213)', () => {
  const frameworkXml = readFileSync(
    new URL('./fixtures/real-framework-award.xml', import.meta.url),
    'utf8',
  );
  const framework = parseEFormsNotice(frameworkXml, {
    noticeId: '200213',
    eFormsId: 'ae1e45eb-f44e-4082-a3f3-f3d9db7168a0',
    procedureId: '29271',
    parsedAt: '2026-12-19T00:00:00.000Z',
  });

  it('extracts lot and notice level framework maximum values', () => {
    expect(framework.awards.length).toBeGreaterThan(0);
    const lot1 = framework.awards.find((award) => award.lotId === 'LOT-0001');
    expect(lot1).toBeDefined();
    expect(lot1?.value).toBeUndefined();
    expect(lot1?.frameworkValue).toEqual({ amount: 141000000, currency: 'EUR' });
    expect(lot1?.noticeFrameworkValue).toEqual({ amount: 257250000, currency: 'EUR' });
    expect(lot1?.sourceUrl).toBe(
      'https://www.hankintailmoitukset.fi/fi/public/procedure/29271/enotice/200213',
    );

    const lot2 = framework.awards.find((award) => award.lotId === 'LOT-0002');
    expect(lot2?.frameworkValue).toEqual({ amount: 5350000, currency: 'EUR' });
  });
});

describe('parseEFormsNotice (real framework notice with zero payable amount 200523)', () => {
  const zeroXml = readFileSync(
    new URL('./fixtures/real-framework-zero-value.xml', import.meta.url),
    'utf8',
  );
  const zero = parseEFormsNotice(zeroXml, {
    noticeId: '200523',
    eFormsId: 'eb62d8d2-c78d-444e-b995-69705f2705b9',
    procedureId: '30435',
    parsedAt: '2026-12-19T00:00:00.000Z',
  });

  it('treats zero PayableAmount as unknown and uses the BT-271 root framework maximum', () => {
    expect(zero.title).toBe('Verkkotallennusjärjestelmien hankinta');
    expect(zero.awards.length).toBeGreaterThan(0);
    expect(zero.awards[0]?.noticeTitle).toBe('Verkkotallennusjärjestelmien hankinta');
    for (const award of zero.awards) {
      expect(award.value).toBeUndefined();
      expect(award.frameworkValue).toBeUndefined();
      // Root RequestedTenderTotal/FrameworkMaximumAmount (25.4M), matching Hilma's BT-271.
      expect(award.noticeFrameworkValue).toEqual({ amount: 25400000, currency: 'EUR' });
      expect(award.sourceUrl).toBe(
        'https://www.hankintailmoitukset.fi/fi/public/procedure/30435/enotice/200523',
      );
    }
  });
});

describe('parseEFormsNotice (real notice with national contract values 200333)', () => {
  const nationalXml = readFileSync(
    new URL('./fixtures/real-national-contract-value.xml', import.meta.url),
    'utf8',
  );
  const national = parseEFormsNotice(nationalXml, {
    noticeId: '200333',
    eFormsId: '4bd743d4-f734-4a79-b799-74d6a0755604',
    procedureId: '36907',
    parsedAt: '2026-12-19T00:00:00.000Z',
  });

  it('falls back to NationalExtension ContractValueAmount when BT-720 is missing', () => {
    expect(national.awards).toHaveLength(5);
    expect(national.awards.find((award) => award.lotId === 'LOT-0001')?.value).toEqual({
      amount: 18000,
      currency: 'EUR',
    });
    expect(national.awards.find((award) => award.lotId === 'LOT-0002')?.value).toEqual({
      amount: 14880,
      currency: 'EUR',
    });
    // Lots 3-5 have no PayableAmount in LotTender; values come from the national extension.
    expect(national.awards.find((award) => award.lotId === 'LOT-0003')?.value).toEqual({
      amount: 25200,
      currency: 'EUR',
    });
    expect(national.awards.find((award) => award.lotId === 'LOT-0004')?.value).toEqual({
      amount: 8544,
      currency: 'EUR',
    });
    expect(national.awards.find((award) => award.lotId === 'LOT-0005')?.value).toEqual({
      amount: 576,
      currency: 'EUR',
    });
    expect(national.awards[0]?.noticeTotalValue).toEqual({ amount: 67200, currency: 'EUR' });
  });
});
