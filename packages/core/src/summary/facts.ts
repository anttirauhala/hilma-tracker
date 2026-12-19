import { itCategoryById, primaryItCategory } from '../config/watchlist';
import type { AwardRecord, CompanyRecord } from '../types';
import { sha256Hex, stableStringify } from '../hash';

export const SUMMARY_PROMPT_VERSION = '1.0.0';
export const SUMMARY_WINDOW_MONTHS = 12;

export interface CompanyFactsAward {
  date?: string;
  title?: string;
  buyer?: string;
  value?: { amount: number; currency: string };
  cpv: string[];
  category?: string;
  lotId?: string;
}

export interface CompanyFacts {
  companyName: string;
  businessId?: string;
  generatedFor: string;
  windowMonths: number;
  winCountTotal: number;
  winCountWindow: number;
  totalValueWindowEur: number;
  otherCurrencies: string[];
  missingValueCount: number;
  firstWinAt?: string;
  lastWinAt?: string;
  buyersTop: { name: string; count: number }[];
  categoriesTop: { id: string; labelFi: string; count: number }[];
  awards: CompanyFactsAward[];
  dataNotes: string[];
}

export function effectiveAwardDate(award: AwardRecord): string | undefined {
  return award.publicationDate ?? award.awardDate;
}

export function buildCompanyFacts(
  company: CompanyRecord,
  awards: AwardRecord[],
  now: Date = new Date(),
  options: { windowMonths?: number; maxAwards?: number } = {},
): CompanyFacts {
  const windowMonths = options.windowMonths ?? SUMMARY_WINDOW_MONTHS;
  const maxAwards = options.maxAwards ?? 25;
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - windowMonths);
  const cutoffIso = cutoff.toISOString().slice(0, 10);

  const sorted = [...awards].sort((a, b) =>
    (effectiveAwardDate(b) ?? '').localeCompare(effectiveAwardDate(a) ?? ''),
  );
  const windowAwards = sorted.filter((award) => {
    const date = effectiveAwardDate(award);
    return !!date && date >= cutoffIso;
  });

  const buyerCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  const currencies = new Set<string>();
  let totalValueWindowEur = 0;
  let missingValueCount = 0;

  for (const award of windowAwards) {
    const buyerName = award.buyer?.name ?? 'Tuntematon ostaja';
    buyerCounts.set(buyerName, (buyerCounts.get(buyerName) ?? 0) + 1);
    const categoryId = award.cpvCategory ?? primaryItCategory(award.cpvCodes ?? []);
    if (categoryId) categoryCounts.set(categoryId, (categoryCounts.get(categoryId) ?? 0) + 1);
    if (award.value) {
      if (award.value.currency === 'EUR') totalValueWindowEur += award.value.amount;
      else currencies.add(award.value.currency);
    } else if (!award.noticeTotalValue) {
      missingValueCount += 1;
    }
  }

  const buyersTop = Array.from(buyerCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fi'))
    .slice(0, 5);

  const categoriesTop = Array.from(categoryCounts.entries())
    .map(([id, count]) => ({ id, labelFi: itCategoryById(id)?.labelFi ?? id, count }))
    .sort((a, b) => b.count - a.count || a.labelFi.localeCompare(b.labelFi, 'fi'))
    .slice(0, 5);

  const dates = sorted.map(effectiveAwardDate).filter((date): date is string => !!date);
  const firstWinAt = company.firstWinAt ?? (dates.length ? dates[dates.length - 1] : undefined);
  const lastWinAt = company.lastWinAt ?? dates[0];

  const factsAwards: CompanyFactsAward[] = windowAwards.slice(0, maxAwards).map((award) => ({
    date: effectiveAwardDate(award),
    title: award.lotTitle ?? award.contract?.title,
    buyer: award.buyer?.name,
    value: award.value,
    cpv: award.cpvCodes ?? [],
    category: award.cpvCategory ?? primaryItCategory(award.cpvCodes ?? []),
    lotId: award.lotId,
  }));

  const dataNotes: string[] = ['Perustuu Hilma-järjestelmän jälki-ilmoituksiin (julkiset hankinnat).'];
  if (missingValueCount > 0) dataNotes.push(`${missingValueCount} voitolta puuttuu ilmoitettu arvo.`);
  if (currencies.size > 0) {
    dataNotes.push(
      `Osa arvoista on muissa valuutoissa (${Array.from(currencies).join(', ')}), eikä niitä sisällytetty euromääräiseen summaan.`,
    );
  }
  if (sorted.length > maxAwards) {
    dataNotes.push(
      `Voittoja on enemmän kuin listatut ${factsAwards.length}; yhteenveto painottuu uusimpiin.`,
    );
  }
  if (windowAwards.length === 0) dataNotes.push('Tarkastelujaksolla ei ole voittoja.');

  return {
    companyName: company.name,
    businessId: company.businessId ?? company.normalizedBusinessId,
    generatedFor: now.toISOString().slice(0, 10),
    windowMonths,
    winCountTotal: company.winCount || sorted.length,
    winCountWindow: windowAwards.length,
    totalValueWindowEur,
    otherCurrencies: Array.from(currencies),
    missingValueCount,
    firstWinAt,
    lastWinAt,
    buyersTop,
    categoriesTop,
    awards: factsAwards,
    dataNotes,
  };
}

export function buildSummaryInputHash(facts: CompanyFacts): string {
  const { generatedFor: _generatedFor, ...stable } = facts;
  return sha256Hex(`${SUMMARY_PROMPT_VERSION}:${stableStringify(stable)}`);
}

export function buildCompanyFactsHash(
  company: CompanyRecord,
  awards: AwardRecord[],
  now: Date = new Date(),
): string {
  return buildSummaryInputHash(buildCompanyFacts(company, awards, now));
}

export function formatEurFi(amount: number): string {
  return new Intl.NumberFormat('fi-FI', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDateFi(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat('fi-FI', { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

/** Deterministic fallback used when the AI call fails or is unavailable. */
export function fallbackSummaryFi(facts: CompanyFacts): string {
  const parts: string[] = [];
  const count = facts.winCountWindow;
  parts.push(
    `${facts.companyName} on voittanut viimeisten ${facts.windowMonths} kuukauden aikana ${count} julkista kilpailutusta.`,
  );
  if (facts.totalValueWindowEur > 0) {
    parts.push(`Voittojen ilmoitettu yhteenlaskettu arvo on noin ${formatEurFi(facts.totalValueWindowEur)}.`);
  }
  if (facts.lastWinAt) parts.push(`Viimeisin voitto on päivätty ${formatDateFi(facts.lastWinAt)}.`);
  if (facts.buyersTop.length > 0) {
    const top = facts.buyersTop[0];
    parts.push(
      `Yleisin ostaja on ${top.name} (${top.count} ${top.count === 1 ? 'voitto' : 'voittoa'}).`,
    );
  }
  if (facts.categoriesTop.length > 0) {
    parts.push(`Voitot painottuvat kategoriaan ${facts.categoriesTop[0].labelFi}.`);
  }
  if (facts.missingValueCount > 0) parts.push('Osalta voitoista puuttuu ilmoitettu arvo.');
  parts.push('Yhteenveto perustuu Hilma-jälki-ilmoituksiin eikä kuvaa sopimusten toteutunutta arvoa.');
  return parts.join(' ');
}

