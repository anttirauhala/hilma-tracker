// Domain- and API-types shared by core, backend, scripts and the web app.
// This file must stay dependency-free so the React app can safely import it.

export interface LocalizedText {
  fi?: string;
  sv?: string;
  en?: string;
  default?: string;
}

export type PartyRole = 'lead' | 'member';

export interface PartyRef {
  orgId?: string;
  name?: string;
  businessId?: string;
  normalizedBusinessId?: string;
  country?: string;
  role?: PartyRole;
}

export interface Money {
  amount: number;
  currency: string;
}

export interface AwardContractInfo {
  id?: string;
  referenceId?: string;
  title?: string;
  uri?: string;
  framework?: boolean;
  /** Winner decision date (BT-1451). */
  awardDate?: string;
  /** Contract conclusion date (BT-145). */
  conclusionDate?: string;
}

/** One winner organisation for one lot result in one award notice. */
export interface AwardRecord {
  noticeId: string;
  /** Stable key within a notice: `${lotResultId}#${orgId}`. Also the DynamoDB sort key. */
  awardKey: string;
  eFormsId?: string;
  procedureId?: string;
  noticeNumber?: string;
  noticeType?: string;
  /** Notice-level procurement title (cleaned), if available. */
  noticeTitle?: string;
  /** Date the notice was published (YYYY-MM-DD). Used for windows and sorting. */
  publicationDate?: string;
  /** Date used as the DynamoDB sort key (publicationDate, or awardDate fallback). Always set by the backend. */
  publishedDate?: string;
  /** Winner decision date from SettledContract (BT-1451), YYYY-MM-DD. */
  awardDate?: string;
  lotId: string;
  lotResultId: string;
  lotTitle?: string;
  lotDescription?: string;
  cpvCodes: string[];
  cpvCategory?: string;
  buyer?: PartyRef;
  companyId: string;
  company: PartyRef & { companyId: string };
  /** All tenderers of the winning tender (for consortium display). */
  coWinners?: PartyRef[];
  /** Value of the winning tender (BT-720), if published. */
  value?: Money;
  /** Notice-level total value (BT-161), if published. */
  noticeTotalValue?: Money;
  /** Framework agreement maximum value (BT-271) for this award's lot, when published. Not part of `value`. */
  frameworkValue?: Money;
  /** Notice-level framework agreement maximum value (all lots), when published. Not part of `value`. */
  noticeFrameworkValue?: Money;
  contract?: AwardContractInfo;
  sourceUrl: string;
  rawS3Key?: string;
  parserVersion: string;
  parsedAt: string;
  /** Internal DynamoDB GSI values (set by the backend before persisting). */
  feedKey?: string;
  feedSort?: string;
}

export interface ParsedLot {
  lotId: string;
  title?: string;
  titles?: LocalizedText;
  description?: string;
  cpvCodes: string[];
  /** Primary CPV code (MainCommodityClassification), if present. Used for IT relevance filtering. */
  mainCpv?: string;
  procurementType?: string;
  nuts?: string[];
  /** Framework agreement maximum value for the lot (BT-271), if published. */
  frameworkValue?: Money;
}

export interface ParsedNotice {
  noticeId: string;
  eFormsId?: string;
  procedureId?: string;
  noticeNumber?: string;
  noticeType?: string;
  version?: string;
  issueDate?: string;
  title?: string;
  titles?: LocalizedText;
  buyer?: PartyRef;
  lots: ParsedLot[];
  awards: AwardRecord[];
  warnings: string[];
  parserVersion: string;
}

export type NoticeStatus = 'queued' | 'parsed' | 'skipped' | 'failed';

/** Canonical record of one Hilma notice (dedupe, processing state, search metadata). */
export interface NoticeRecord {
  noticeId: string;
  eFormsId?: string;
  procedureId?: string;
  status: NoticeStatus;
  skipReason?: string;
  /** Hash of the search metadata, used to detect corrigenda / changed notices. */
  contentHash?: string;
  /** Hash of the fetched XML document. */
  xmlHash?: string;
  /** Hash carried in the SQS message; lets the worker skip duplicate deliveries. */
  expectedHash?: string;
  parserVersion?: string;
  rawS3Key?: string;
  titleFi?: string;
  buyerName?: string;
  publicationDate?: string;
  mainType?: string;
  cpvCodes?: string[];
  itRelevant?: boolean;
  awardCount?: number;
  companyIds?: string[];
  warnings?: string[];
  error?: string;
  attempts?: number;
  createdAt?: string;
  updatedAt?: string;
  processedAt?: string;
}

export interface CompanyRecord {
  companyId: string;
  name: string;
  businessId?: string;
  normalizedBusinessId?: string;
  country?: string;
  aliases?: string[];
  /** Lowercased name used for prefix search. */
  nameSearch: string;
  firstWinAt?: string;
  lastWinAt?: string;
  winCount: number;
  winCount12m: number;
  totalValue12mEur: number;
  totalValue12mCurrency: string;
  cpvCategories?: string[];
  buyersTop?: { name: string; count: number }[];
  summaryFi?: string;
  summaryGeneratedAt?: string;
  summaryModelId?: string;
  summaryPromptVersion?: string;
  summaryInputHash?: string;
  summaryFallback?: boolean;
  summaryAttempts?: number;
  summaryDue?: boolean;
  /** Sparse GSI key: set to 'DUE' only while a summary is pending. */
  summaryDueKey?: string;
  /** GSI for recent-companies listing. */
  recentKey?: string;
  recentSort?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SyncStateRecord {
  key: string;
  lastSyncFrom?: string;
  lastSyncTo?: string;
  lastSuccessfulAt?: string;
  lastScanned?: number;
  lastEnqueued?: number;
  lastItMatched?: number;
  lastError?: string;
  updatedAt?: string;
}

// ---------------------------------------------------------------------------
// Hilma API payloads
// ---------------------------------------------------------------------------

export interface SearchNotice {
  noticeId: number;
  titleFi?: string;
  titleSv?: string;
  titleEn?: string;
  organisationNameFi?: string;
  organisationNationalRegistrationNumber?: string;
  descriptionFi?: string;
  cpvCodes?: string | string[];
  mainType?: string;
  datePublished?: string;
  expirationDate?: string;
  nutsCodes?: string[] | string;
  procedureType?: string;
  procurementTypeCode?: string;
  estimatedValue?: number;
  currency?: string;
  deadline?: string;
  isPlan?: boolean;
  isCancelled?: boolean;
  isCorrigendum?: boolean;
  eFormsId?: string;
  procedureId?: number;
  procurementDocumentsUrl?: string;
  sendingSystem?: string;
  [key: string]: unknown;
}

export interface SearchResponse {
  '@odata.count'?: number;
  '@odata.nextLink'?: string;
  value: SearchNotice[];
}

export interface HilmaNoticeDetail {
  id: number | string;
  procedureId?: number | string;
  /** Base64 encoded eForms XML. */
  eForm?: string;
  [key: string]: unknown;
}

export interface HilmaSearchRequest {
  search?: string;
  filter?: string;
  top?: number;
  skip?: number;
  count?: boolean;
  orderby?: string;
  select?: string;
  searchMode?: 'any' | 'all';
  queryType?: 'simple' | 'full';
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// HTTP API response shapes (used by the web app)
// ---------------------------------------------------------------------------

export interface CompanySummary {
  companyId: string;
  name: string;
  businessId?: string;
  lastWinAt?: string;
  winCount: number;
  winCount12m: number;
  totalValue12mEur: number;
  summarySnippet?: string;
}

export interface CompaniesResponse {
  items: CompanySummary[];
  nextCursor?: string | null;
  total?: number;
}

export interface CompanyDetailResponse {
  company: CompanyRecord;
  awards: AwardRecord[];
}

export interface AwardsResponse {
  items: AwardRecord[];
  nextCursor?: string | null;
  count?: number;
}

/**
 * An open IT procurement notice (Hilma ContractNotice) that is still accepting
 * tenders. Stored in its own table so the UI can browse currently open tenders.
 */
export interface OpenNoticeRecord {
  noticeId: string;
  procedureId?: string;
  eFormsId?: string;
  titleFi?: string;
  titleEn?: string;
  descriptionFi?: string;
  buyer?: PartyRef;
  cpvCodes: string[];
  cpvCategory?: string;
  nutsCodes?: string[];
  /** Publication date (when the competition was opened/published), YYYY-MM-DD. */
  publishedDate?: string;
  /** Submission deadline as ISO timestamp from Hilma expirationDate. */
  deadline: string;
  /** Deadline as YYYY-MM-DD for display. */
  deadlineDate?: string;
  estimatedValue?: number;
  currency?: string;
  procedureType?: string;
  procurementTypeCode?: string;
  procurementDocumentsUrl?: string;
  sourceUrl: string;
  mainType?: string;
  createdAt: string;
  updatedAt: string;
  /** Internal DynamoDB GSI values (set by the backend before persisting). */
  feedKey?: string;
  feedSort?: string;
  /** DynamoDB TTL (epoch seconds), after the submission deadline. */
  expiresAt?: number;
}

export type OpenNoticeSort = 'deadline' | 'published' | 'value';

export interface OpenNoticesResponse {
  items: OpenNoticeRecord[];
  nextCursor?: string | null;
  count?: number;
  total?: number;
}

// ---------------------------------------------------------------------------
// Dashboard aggregates
// ---------------------------------------------------------------------------

export interface MonthlyContractValue {
  /** Month key in YYYY-MM format. */
  month: string;
  /** Finnish label, e.g. "tammi 2026". */
  labelFi: string;
  totalValueEur: number;
  awardCount: number;
  companyCount: number;
}

export interface DashboardCategoryItem {
  id: string;
  labelFi: string;
  totalValueEur: number;
  awardCount: number;
}

export interface DashboardBuyerItem {
  name: string;
  totalValueEur: number;
  awardCount: number;
}

export interface DashboardCompanyItem {
  companyId: string;
  name: string;
  totalValueEur: number;
  awardCount: number;
}

export interface DashboardTotals {
  totalValueEur: number;
  /** Awards that have a published EUR value (denominator for averageValueEur). */
  valuedAwardCount: number;
  /** Average published EUR value per valued award. */
  averageValueEur: number;
  awardCount: number;
  companyCount: number;
  buyerCount: number;
  recent30d: {
    awardCount: number;
    totalValueEur: number;
    companyCount: number;
  };
}

export interface DashboardResponse {
  generatedAt: string;
  windowMonths: number;
  monthly: MonthlyContractValue[];
  totals: DashboardTotals;
  categories: DashboardCategoryItem[];
  topBuyers: DashboardBuyerItem[];
  topCompanies: DashboardCompanyItem[];
  recentAwards: AwardRecord[];
}

export interface MetaResponse {
  lastSync?: SyncStateRecord | null;
  watchlist: {
    noticeMainType: string;
    cpvPrefixes: string[];
    categories: { id: string; labelFi: string; descriptionFi?: string }[];
  };
  modelId: string;
  source: {
    name: string;
    url: string;
    attribution: string;
  };
  generatedAt: string;
}

