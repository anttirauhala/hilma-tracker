import { describe, expect, it } from 'vitest';
import {
  IT_CATEGORIES,
  IT_CPV_PREFIXES,
  buildItCpvSearchFilter,
  isItCpv,
  isPrimaryItCpv,
  matchesCpvPrefixes,
  parseCpvField,
  primaryItCategory,
} from '../src/config/watchlist';

describe('IT CPV watchlist', () => {
  it('parses CPV fields', () => {
    expect(parseCpvField('72200000, 72000000')).toEqual(['72200000', '72000000']);
    expect(parseCpvField(['30200000', '30200000'])).toEqual(['30200000']);
    expect(parseCpvField('30200000 32420000')).toEqual(['30200000', '32420000']);
    expect(parseCpvField(undefined)).toEqual([]);
  });

  it('matches prefixes', () => {
    expect(isItCpv('72200000')).toBe(true);
    expect(isItCpv('30200000')).toBe(true);
    expect(isItCpv('45000000')).toBe(false);
    expect(matchesCpvPrefixes(['45000000', '64200000'])).toBe(true);
    expect(matchesCpvPrefixes(['45000000'])).toBe(false);
  });

  it('classifies categories', () => {
    expect(primaryItCategory(['72200000', '30200000'])).toBe('it-services');
    expect(primaryItCategory(['30200000'])).toBe('hardware');
    expect(primaryItCategory(['32420000'])).toBe('network-equipment');
    expect(primaryItCategory(['64200000'])).toBe('telecom-services');
    expect(primaryItCategory(['45000000'])).toBeUndefined();
  });

  it('checks primary CPV IT relevance', () => {
    expect(isPrimaryItCpv('72200000')).toBe(true);
    expect(isPrimaryItCpv('30200000')).toBe(true);
    expect(isPrimaryItCpv('34600000')).toBe(false);
    expect(isPrimaryItCpv(undefined)).toBe(false);
    expect(isPrimaryItCpv(null)).toBe(false);
  });

  it('has a non-empty prefix list', () => {
    expect(IT_CPV_PREFIXES.length).toBeGreaterThan(0);
    expect(IT_CATEGORIES.every((category) => category.cpvPrefixes.length > 0 && category.labelFi.length > 0)).toBe(
      true,
    );
  });
});


describe('buildItCpvSearchFilter', () => {
  it('builds the verified search.ismatch filter', () => {
    expect(buildItCpvSearchFilter(['72', '48'])).toBe(
      "search.ismatch('72*','cpvCodes','full','any') or search.ismatch('48*','cpvCodes','full','any')",
    );
    expect(buildItCpvSearchFilter()).toContain("search.ismatch('72*','cpvCodes','full','any')");
    expect(buildItCpvSearchFilter(['302'], 'otherCpv')).toBe("search.ismatch('302*','otherCpv','full','any')");
  });
});
