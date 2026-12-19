const FINNISH_BUSINESS_ID = /^\d{7}-\d$/;

const LEGAL_FORM_SUFFIXES = [
  'oyj',
  'oy',
  'abp',
  'ab',
  'ltd',
  'limited',
  'gmbh',
  'a/s',
  'aps',
  'inc',
  'llc',
  'plc',
  'corp',
  'corporation',
];

/**
 * Normalises a business identifier (Y-tunnus / VAT number).
 * FI12345678 -> 1234567-8, 12345678 -> 1234567-8, 1234567-8 stays as is.
 * Foreign or unknown identifiers are returned trimmed.
 */
export function normalizeBusinessId(raw?: string | null): string | undefined {
  if (raw == null) return undefined;
  const original = String(raw).trim();
  if (!original) return undefined;
  const compact = original.toUpperCase().replace(/\s+/g, '');
  if (FINNISH_BUSINESS_ID.test(compact)) return compact;
  if (/^FI\d{8}$/.test(compact)) return `${compact.slice(2, 9)}-${compact.slice(9)}`;
  if (/^\d{8}$/.test(compact)) return `${compact.slice(0, 7)}-${compact.slice(7)}`;
  return original;
}

export function isFinnishBusinessId(id?: string | null): boolean {
  return !!id && FINNISH_BUSINESS_ID.test(id);
}

/** Lowercases, normalises unicode and strips punctuation for matching. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[.,;:!?'"`´’‘“”()[\]{}/\\&+*]/g, ' ')
    .replace(/[‐‑‒–—―-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Removes common legal form suffixes (oy, oyj, ab, ltd, ...) from a normalised name. */
export function stripLegalForm(normalizedName: string): string {
  let result = normalizedName;
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of LEGAL_FORM_SUFFIXES) {
      if (result.endsWith(` ${suffix}`)) {
        result = result.slice(0, -(suffix.length + 1)).trim();
        changed = true;
      }
    }
  }
  return result || normalizedName;
}

export function slugKey(name: string): string {
  return normalizeName(name).replace(/\s+/g, '-');
}

export interface CompanyIdentityInput {
  name?: string;
  businessId?: string;
  fallbackId?: string;
}

export interface CompanyIdentity {
  companyId: string;
  normalizedBusinessId?: string;
  nameSearch: string;
  companyName?: string;
}

/**
 * Derives a stable company id:
 *  - fi:<y-tunnus>     for Finnish business ids (primary key)
 *  - org:<id>          for other known business ids
 *  - name:<slug>       for companies without an id
 *  - unknown:<id>      last resort
 */
export function deriveCompanyIdentity(input: CompanyIdentityInput): CompanyIdentity {
  const companyName = input.name ? input.name.replace(/\s+/g, ' ').trim() : undefined;
  const normalizedBusinessId = normalizeBusinessId(input.businessId);
  const nameSearch = companyName ? normalizeName(companyName) : '';

  let companyId: string;
  if (normalizedBusinessId && isFinnishBusinessId(normalizedBusinessId)) {
    companyId = `fi:${normalizedBusinessId}`;
  } else if (normalizedBusinessId) {
    companyId = `org:${normalizedBusinessId.toLowerCase()}`;
  } else if (nameSearch) {
    companyId = `name:${slugKey(stripLegalForm(nameSearch))}`;
  } else {
    companyId = `unknown:${(input.fallbackId ?? 'tuntematon').toLowerCase()}`;
  }

  return {
    companyId,
    normalizedBusinessId,
    nameSearch,
    companyName,
  };
}

/** Converts a date string such as 2026-01-31+02:00 or 2026-01-31Z to YYYY-MM-DD. */
export function toIsoDate(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const value = String(raw).trim();
  if (!value) return undefined;
  const prefix = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (prefix) return prefix[1];
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed).toISOString().slice(0, 10);
}
