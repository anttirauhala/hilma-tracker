export type CompanySort = 'name' | 'recent' | 'wins' | 'value';

export type DocumentType = 'financial_statement' | 'company_dates' | 'other';

export type DocumentSource = 'prh' | 'manual';

/** Only date fields extracted from PRH KREK; no names, addresses or other personal data. */
export interface KrekCompanyDates {
  registrationDate?: string;
  registrationYear?: number;
  endDate?: string;
  lastModifiedDate?: string;
  latestRegisteredNoticeDate?: string;
}

export interface CollectorCompany {
  companyId: string;
  name: string;
  businessId?: string;
  normalizedBusinessId?: string;
  aliases?: string[];
  winCount?: number;
  winCount12m?: number;
  totalValue12mEur?: number;
  lastWinAt?: string;
}

export interface CandidateDocument {
  documentType: DocumentType;
  title: string;
  publishedDate?: string;
  sourceUrl: string;
  source: DocumentSource;
  format: 'pdf' | 'markdown';
  content: Buffer | string;
  contentType?: string;
  note?: string;
}

export interface CollectedDocument {
  companyId: string;
  documentType: DocumentType;
  title: string;
  publishedDate?: string;
  sourceUrl: string;
  source: DocumentSource;
  localPath: string;
  metadataPath: string;
  bytes: number;
  contentType?: string;
  note?: string;
}

export interface RawArtifact {
  relativePath: string;
  content: Buffer | string;
}

export interface CollectedRawFile {
  relativePath: string;
  bytes: number;
}

export interface CompanyCollectionResult {
  index: number;
  company: CollectorCompany;
  ytjMainBusinessLine?: string;
  ytjWebsite?: string;
  krekDates?: KrekCompanyDates;
  prhPeriods: string[];
  documents: CollectedDocument[];
  rawFiles: CollectedRawFile[];
  errors: string[];
  notes: string[];
}

export interface RunManifest {
  startedAt: string;
  finishedAt: string;
  begin: number;
  end: number;
  sort: CompanySort;
  totalCompaniesInDatabase: number;
  selectedCompanies: number;
  outputDir: string;
  results: CompanyCollectionResult[];
}
