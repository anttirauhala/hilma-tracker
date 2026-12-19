// IT-sector watchlist configuration. Pure TypeScript, no dependencies,
// so it can be imported both by backend functions and the web app.

export interface ItCategory {
  id: string;
  labelFi: string;
  descriptionFi?: string;
  /** CPV code prefixes that belong to this category. */
  cpvPrefixes: string[];
}

export const IT_CATEGORIES: ItCategory[] = [
  {
    id: 'it-services',
    labelFi: 'IT-palvelut',
    descriptionFi:
      'Ohjelmistokehitys, IT-konsultointi, tietojenkäsittely, internet- ja tukipalvelut (CPV 72...)',
    cpvPrefixes: ['72'],
  },
  {
    id: 'software',
    labelFi: 'Ohjelmistot',
    descriptionFi: 'Ohjelmistopaketit ja -lisenssit (CPV 48...)',
    cpvPrefixes: ['48'],
  },
  {
    id: 'hardware',
    labelFi: 'Tietokoneet ja oheislaitteet',
    descriptionFi: 'Tietokoneet, näytöt ja oheislaitteet (CPV 302...)',
    cpvPrefixes: ['302'],
  },
  {
    id: 'network-equipment',
    labelFi: 'Verkko- ja tietoliikennelaitteet',
    descriptionFi: 'Verkkolaitteet ja tietoliikennevälineet (CPV 324..., 325...)',
    cpvPrefixes: ['324', '325'],
  },
  {
    id: 'telecom-services',
    labelFi: 'Tietoliikennepalvelut',
    descriptionFi: 'Tietoliikenne- ja dataverkkopalvelut (CPV 642...)',
    cpvPrefixes: ['642'],
  },
  {
    id: 'it-hardware-support',
    labelFi: 'IT-laitteiden ylläpito ja korjaus',
    descriptionFi: 'Tietokone- ja laitekorjauspalvelut (CPV 503...)',
    cpvPrefixes: ['503'],
  },
];

export const IT_CPV_PREFIXES: string[] = IT_CATEGORIES.flatMap((category) => category.cpvPrefixes);

export const WATCHLIST = {
  noticeMainType: 'ContractAwardNotices',
  itCategories: IT_CATEGORIES,
  itCpvPrefixes: IT_CPV_PREFIXES,
  summaryWindowMonths: 12,
} as const;

/** Extracts 8-digit CPV codes from the various shapes the search API may return. */
export function parseCpvField(value: unknown): string[] {
  if (value == null) return [];
  const raw = Array.isArray(value) ? value.join(' ') : String(value);
  const matches = raw.match(/\b\d{8}\b/g) ?? [];
  return Array.from(new Set(matches));
}

export function matchesCpvPrefixes(cpvCodes: string[], prefixes: string[] = IT_CPV_PREFIXES): boolean {
  return cpvCodes.some((code) => prefixes.some((prefix) => code.startsWith(prefix)));
}

export function itCategoriesForCpv(code: string): ItCategory[] {
  return IT_CATEGORIES.filter((category) => category.cpvPrefixes.some((prefix) => code.startsWith(prefix)));
}

export function isItCpv(code: string): boolean {
  return itCategoriesForCpv(code).length > 0;
}

export function itCategoryById(id: string | undefined): ItCategory | undefined {
  if (!id) return undefined;
  return IT_CATEGORIES.find((category) => category.id === id);
}

/** Returns the primary IT category id for a list of CPV codes (first matching code wins). */
export function primaryItCategory(cpvCodes: string[]): string | undefined {
  for (const code of cpvCodes) {
    const match = itCategoriesForCpv(code)[0];
    if (match) return match.id;
  }
  return undefined;
}

/** True when the procurement's primary CPV code (MainCommodityClassification) is in the IT watchlist. */
export function isPrimaryItCpv(code: string | undefined | null): boolean {
  return !!code && isItCpv(code);
}

/**
 * Builds an Azure AI Search filter clause that matches IT CPV codes.
 * Verified against the Hilma search API (Dec 2026): search.ismatch with a wildcard
 * on cpvCodes works, while cpvCodes/any(c: startswith(c,'72')) is rejected with HTTP 400.
 */
export function buildItCpvSearchFilter(
  prefixes: string[] = IT_CPV_PREFIXES,
  field = 'cpvCodes',
): string {
  return prefixes
    .map((prefix) => `search.ismatch('${prefix}*','${field}','full','any')`)
    .join(' or ');
}
