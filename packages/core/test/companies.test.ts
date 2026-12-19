import { describe, expect, it } from 'vitest';
import {
  deriveCompanyIdentity,
  isFinnishBusinessId,
  normalizeBusinessId,
  normalizeName,
  stripLegalForm,
  toIsoDate,
} from '../src/companies';

describe('normalizeBusinessId', () => {
  it('normalises Finnish formats', () => {
    expect(normalizeBusinessId('1234567-8')).toBe('1234567-8');
    expect(normalizeBusinessId('FI12345678')).toBe('1234567-8');
    expect(normalizeBusinessId('fi12345678')).toBe('1234567-8');
    expect(normalizeBusinessId('12345678')).toBe('1234567-8');
    expect(normalizeBusinessId('123 4567-8')).toBe('1234567-8');
    expect(normalizeBusinessId(' SE556123456701 ')).toBe('SE556123456701');
    expect(normalizeBusinessId('')).toBeUndefined();
    expect(normalizeBusinessId(null)).toBeUndefined();
  });

  it('validates Finnish ids', () => {
    expect(isFinnishBusinessId('1234567-8')).toBe(true);
    expect(isFinnishBusinessId('SE556123456701')).toBe(false);
    expect(isFinnishBusinessId(undefined)).toBe(false);
  });
});

describe('name normalisation', () => {
  it('normalizes punctuation and case', () => {
    expect(normalizeName('  Malli-Ohjelmisto Oy. ')).toBe('malli ohjelmisto oy');
    expect(normalizeName('Åbo Akademi (IT)')).toBe('åbo akademi it');
    expect(stripLegalForm('malliohjelmisto oy')).toBe('malliohjelmisto');
    expect(stripLegalForm('nokia oyj')).toBe('nokia');
    expect(stripLegalForm('acme ab')).toBe('acme');
    expect(stripLegalForm('malliohjelmisto')).toBe('malliohjelmisto');
  });
});

describe('deriveCompanyIdentity', () => {
  it('prefers Finnish business id', () => {
    expect(deriveCompanyIdentity({ name: 'Malliohjelmisto Oy', businessId: 'FI12345678' })).toMatchObject({
      companyId: 'fi:1234567-8',
      normalizedBusinessId: '1234567-8',
      nameSearch: 'malliohjelmisto oy',
    });
  });

  it('falls back to name', () => {
    expect(deriveCompanyIdentity({ name: 'Malliohjelmisto Oy' }).companyId).toBe('name:malliohjelmisto');
  });

  it('handles foreign ids', () => {
    expect(deriveCompanyIdentity({ name: 'Nordic Cloud AB', businessId: 'SE556123456701' }).companyId).toBe(
      'org:se556123456701',
    );
  });

  it('handles missing data', () => {
    expect(deriveCompanyIdentity({ fallbackId: 'ORG-0009' }).companyId).toBe('unknown:org-0009');
  });
});

describe('toIsoDate', () => {
  it('parses eForms dates', () => {
    expect(toIsoDate('2026-11-06+02:00')).toBe('2026-11-06');
    expect(toIsoDate('2026-11-06Z')).toBe('2026-11-06');
    expect(toIsoDate('not a date')).toBeUndefined();
    expect(toIsoDate(undefined)).toBeUndefined();
  });
});
