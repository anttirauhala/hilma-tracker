import type {
  CandidateDocument,
  CollectorCompany,
  KrekCompanyDates,
  RawArtifact,
} from './types';
import { fetchKrekCompanyDates, krekCompanyUrl, renderKrekDatesMarkdown } from './krek';
import { fetchPrhFinancialStatements } from './prh';
import { fetchYtjCompanyInfo } from './ytj';

export interface CompanyDiscoveryResult {
  ytjMainBusinessLine?: string;
  ytjWebsite?: string;
  krekDates?: KrekCompanyDates;
  prhPeriods: string[];
  candidates: CandidateDocument[];
  rawFiles: RawArtifact[];
  errors: string[];
  notes: string[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Collects company data exclusively from PRH open data APIs:
 *  - YTJ API: company basic information and website
 *  - XBRL API: digital financial statements (when available)
 */
export async function collectCompanyDocuments(
  company: CollectorCompany,
): Promise<CompanyDiscoveryResult> {
  const errors: string[] = [];
  const notes: string[] = [];
  const candidates: CandidateDocument[] = [];
  const rawFiles: RawArtifact[] = [];

  let ytjInfo;
  if (company.businessId) {
    try {
      ytjInfo = await fetchYtjCompanyInfo(company.businessId);
    } catch (error) {
      errors.push(`YTJ: ${messageOf(error)}`);
    }
  }
  const companyName = company.name || ytjInfo?.currentName || company.companyId;

  let krekDates: KrekCompanyDates | undefined;
  if (company.businessId) {
    try {
      krekDates = await fetchKrekCompanyDates(company.businessId);
      if (krekDates) {
        candidates.push({
          documentType: 'company_dates',
          title: 'Yrityksen ajankohdat (PRH KREK)',
          sourceUrl: krekCompanyUrl(company.businessId),
          source: 'prh',
          format: 'markdown',
          content: renderKrekDatesMarkdown(krekDates),
          contentType: 'text/markdown',
          note: 'Vain päivämäärät, ei henkilötietoja',
        });
      } else {
        notes.push('PRH KREK: päivämääriä ei löytynyt');
      }
    } catch (error) {
      errors.push(`PRH KREK: ${messageOf(error)}`);
    }
  }

  let prhPeriods: string[] = [];
  if (company.businessId) {
    try {
      const prh = await fetchPrhFinancialStatements(companyName, company.businessId);
      prhPeriods = prh.periods;
      errors.push(...prh.errors);
      notes.push(...prh.notes);
      candidates.push(...prh.candidates);
      if (prh.raw) {
        const relativePath = `raw/${company.companyId}/financials/prh-${prh.raw.period}.xbrl`;
        rawFiles.push({ relativePath, content: prh.raw.content });
        notes.push(`PRH XBRL: tilikausi ${prh.raw.period} tallennettu (${relativePath})`);
      }
    } catch (error) {
      errors.push(`PRH XBRL: ${messageOf(error)}`);
    }
  } else {
    notes.push('Y-tunnus puuttuu, PRH-hakua ei voitu tehdä');
  }

  return {
    ytjMainBusinessLine: ytjInfo?.mainBusinessLine,
    ytjWebsite: ytjInfo?.websiteUrl,
    krekDates,
    prhPeriods,
    candidates,
    rawFiles,
    errors,
    notes,
  };
}
