import { itCategoryById, primaryItCategory } from './config/watchlist';
import { effectiveAwardDate } from './summary/facts';
import type {
  AwardRecord,
  DashboardBuyerItem,
  DashboardCategoryItem,
  DashboardCompanyItem,
  DashboardResponse,
  DashboardTotals,
  MonthlyContractValue,
} from './types';

export const DASHBOARD_WINDOW_MONTHS = 12;
export const DASHBOARD_RECENT_DAYS = 30;
export const DASHBOARD_RECENT_AWARD_LIMIT = 12;
export const DASHBOARD_TOP_LIMIT = 20;

const MONTH_NAMES_FI = [
  'tammi',
  'helmi',
  'maalis',
  'huhti',
  'touko',
  'kesä',
  'heinä',
  'elo',
  'syys',
  'loka',
  'marras',
  'joulu',
] as const;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function monthKey(year: number, monthIndex: number): string {
  return `${year}-${pad2(monthIndex + 1)}`;
}

function monthLabelFi(year: number, monthIndex: number): string {
  return `${MONTH_NAMES_FI[monthIndex] ?? pad2(monthIndex + 1)} ${year}`;
}

/**
 * First day (YYYY-MM-01) of the dashboard window, inclusive.
 * With windowMonths=12 and now=2026-12-19 this returns "2026-01-01".
 */
export function dashboardWindowStart(
  now: Date = new Date(),
  windowMonths: number = DASHBOARD_WINDOW_MONTHS,
): string {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (windowMonths - 1), 1));
  return `${monthKey(start.getUTCFullYear(), start.getUTCMonth())}-01`;
}

export interface BuildDashboardOptions {
  now?: Date;
  windowMonths?: number;
  recentDays?: number;
  recentAwardLimit?: number;
  topLimit?: number;
}

interface Bucket {
  totalValueEur: number;
  awardCount: number;
  companyIds: Set<string>;
}

interface CompanyBucket {
  name: string;
  totalValueEur: number;
  awardCount: number;
}

function eurValueOf(award: AwardRecord): number {
  return award.value?.currency === 'EUR' ? award.value.amount : 0;
}

function recentSortDate(award: AwardRecord): string {
  return award.publishedDate ?? award.publicationDate ?? award.awardDate ?? '';
}

function categoryIdOf(award: AwardRecord): string {
  return award.cpvCategory ?? primaryItCategory(award.cpvCodes ?? []) ?? 'other';
}

/**
 * Builds the dashboard aggregates from award rows. Pure and deterministic for a
 * given `now`, so it can be shared by the deployed API and the local dev API.
 *
 * - `monthly`: calendar months covering the last `windowMonths` months (EUR value
 *   is summed from published EUR award values; other currencies still count as awards).
 * - `recentAwards`: awards published within the last `recentDays`, newest first.
 */
export function buildDashboard(
  awards: AwardRecord[],
  options: BuildDashboardOptions = {},
): DashboardResponse {
  const now = options.now ?? new Date();
  const windowMonths = options.windowMonths ?? DASHBOARD_WINDOW_MONTHS;
  const recentDays = options.recentDays ?? DASHBOARD_RECENT_DAYS;
  const recentAwardLimit = options.recentAwardLimit ?? DASHBOARD_RECENT_AWARD_LIMIT;
  const topLimit = options.topLimit ?? DASHBOARD_TOP_LIMIT;

  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (windowMonths - 1), 1));
  const recentCutoffIso = new Date(now.getTime() - recentDays * 86_400_000).toISOString().slice(0, 10);
  const todayIso = now.toISOString().slice(0, 10);

  const monthlyMap = new Map<string, Bucket>();
  for (let i = 0; i < windowMonths; i += 1) {
    const date = new Date(Date.UTC(windowStart.getUTCFullYear(), windowStart.getUTCMonth() + i, 1));
    monthlyMap.set(monthKey(date.getUTCFullYear(), date.getUTCMonth()), {
      totalValueEur: 0,
      awardCount: 0,
      companyIds: new Set<string>(),
    });
  }

  const categoryMap = new Map<string, { totalValueEur: number; awardCount: number }>();
  const buyerMap = new Map<string, { totalValueEur: number; awardCount: number }>();
  const companyMap = new Map<string, CompanyBucket>();
  const companyIds = new Set<string>();
  const recentCompanyIds = new Set<string>();
  const recentAwards: AwardRecord[] = [];

  let totalValueEur = 0;
  let valuedAwardCount = 0;
  let awardCount = 0;
  let recentAwardCount = 0;
  let recentValueEur = 0;
  for (const award of awards) {
    const date = effectiveAwardDate(award) ?? award.publishedDate;
    if (!date) continue;

    if (date >= recentCutoffIso && date <= todayIso) {
      recentAwardCount += 1;
      recentValueEur += eurValueOf(award);
      if (award.companyId) recentCompanyIds.add(award.companyId);
      recentAwards.push(award);
    }

    const bucket = monthlyMap.get(date.slice(0, 7));
    if (!bucket) continue;

    const eurValue = eurValueOf(award);
    bucket.totalValueEur += eurValue;
    bucket.awardCount += 1;
    if (award.companyId) bucket.companyIds.add(award.companyId);

    totalValueEur += eurValue;
    awardCount += 1;
    if (award.value?.currency === 'EUR') valuedAwardCount += 1;
    if (award.companyId) companyIds.add(award.companyId);

    const categoryId = categoryIdOf(award);
    const category = categoryMap.get(categoryId) ?? { totalValueEur: 0, awardCount: 0 };
    category.totalValueEur += eurValue;
    category.awardCount += 1;
    categoryMap.set(categoryId, category);

    const buyerName = award.buyer?.name ?? 'Tuntematon ostaja';
    const buyer = buyerMap.get(buyerName) ?? { totalValueEur: 0, awardCount: 0 };
    buyer.totalValueEur += eurValue;
    buyer.awardCount += 1;
    buyerMap.set(buyerName, buyer);

    let company = companyMap.get(award.companyId);
    if (!company) {
      company = {
        name: award.company.name ?? award.companyId,
        totalValueEur: 0,
        awardCount: 0,
      };
      companyMap.set(award.companyId, company);
    } else if (company.name === award.companyId && award.company.name) {
      company.name = award.company.name;
    }
    company.totalValueEur += eurValue;
    company.awardCount += 1;
  }

  const monthly: MonthlyContractValue[] = Array.from(monthlyMap.entries()).map(([month, bucket]) => {
    const year = Number.parseInt(month.slice(0, 4), 10);
    const monthIndex = Number.parseInt(month.slice(5, 7), 10) - 1;
    return {
      month,
      labelFi: monthLabelFi(year, monthIndex),
      totalValueEur: bucket.totalValueEur,
      awardCount: bucket.awardCount,
      companyCount: bucket.companyIds.size,
    };
  });

  const categories: DashboardCategoryItem[] = Array.from(categoryMap.entries())
    .map(([id, item]) => ({
      id,
      labelFi: id === 'other' ? 'Muut' : (itCategoryById(id)?.labelFi ?? id),
      totalValueEur: item.totalValueEur,
      awardCount: item.awardCount,
    }))
    .sort(
      (a, b) =>
        b.totalValueEur - a.totalValueEur ||
        b.awardCount - a.awardCount ||
        a.labelFi.localeCompare(b.labelFi, 'fi'),
    );
  const topBuyers: DashboardBuyerItem[] = Array.from(buyerMap.entries())
    .map(([name, item]) => ({
      name,
      totalValueEur: item.totalValueEur,
      awardCount: item.awardCount,
    }))
    .sort(
      (a, b) =>
        b.totalValueEur - a.totalValueEur ||
        b.awardCount - a.awardCount ||
        a.name.localeCompare(b.name, 'fi'),
    )
    .slice(0, topLimit);

  const topCompanies: DashboardCompanyItem[] = Array.from(companyMap.entries())
    .map(([companyId, item]) => ({
      companyId,
      name: item.name,
      totalValueEur: item.totalValueEur,
      awardCount: item.awardCount,
    }))
    .sort(
      (a, b) =>
        b.totalValueEur - a.totalValueEur ||
        b.awardCount - a.awardCount ||
        a.name.localeCompare(b.name, 'fi'),
    )
    .slice(0, topLimit);

  recentAwards.sort(
    (a, b) =>
      recentSortDate(b).localeCompare(recentSortDate(a)) ||
      a.noticeId.localeCompare(b.noticeId) ||
      a.awardKey.localeCompare(b.awardKey),
  );

  const totals: DashboardTotals = {
    totalValueEur,
    valuedAwardCount,
    averageValueEur: valuedAwardCount > 0 ? Math.round(totalValueEur / valuedAwardCount) : 0,
    awardCount,
    companyCount: companyIds.size,
    buyerCount: buyerMap.size,
    recent30d: {
      awardCount: recentAwardCount,
      totalValueEur: recentValueEur,
      companyCount: recentCompanyIds.size,
    },
  };

  return {
    generatedAt: now.toISOString(),
    windowMonths,
    monthly,
    totals,
    categories,
    topBuyers,
    topCompanies,
    recentAwards: recentAwards.slice(0, recentAwardLimit),
  };
}
