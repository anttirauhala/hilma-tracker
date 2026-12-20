import type { HilmaNoticeDetail, HilmaSearchRequest, SearchResponse } from '../types';

export const HILMA_BASE_URL = 'https://api.hankintailmoitukset.fi';
export const HILMA_SEARCH_PATH = '/avp/eformnotices/docs/search';
export const HILMA_EFORMS_NOTICE_PATH = '/avp-eforms/external-read/v1/notice';

/** Fields requested from the search index by default. */
export const HILMA_SEARCH_SELECT = [
  'noticeId',
  'titleFi',
  'titleSv',
  'titleEn',
  'organisationNameFi',
  'organisationNationalRegistrationNumber',
  'descriptionFi',
  'cpvCodes',
  'nutsCodes',
  'datePublished',
  'expirationDate',
  'procedureType',
  'procurementTypeCode',
  'estimatedValue',
  'currency',
  'deadline',
  'isPlan',
  'isCancelled',
  'isCorrigendum',
  'eFormsId',
  'procedureId',
  'procurementDocumentsUrl',
  'sendingSystem',
  'mainType',
].join(',');

export class HilmaApiError extends Error {
  readonly status: number;
  readonly body?: string;
  readonly url: string;

  constructor(message: string, options: { status: number; body?: string; url: string }) {
    super(message);
    this.name = 'HilmaApiError';
    this.status = options.status;
    this.body = options.body;
    this.url = options.url;
  }

  get isRetryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export interface HilmaClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface SearchAllOptions {
  pageSize?: number;
  maxPages?: number;
  onPage?: (page: SearchResponse, pageIndex: number) => Promise<void> | void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function backoffDelay(baseMs: number, attempt: number): number {
  const exponential = baseMs * 2 ** attempt;
  const jitter = Math.floor(Math.random() * baseMs * 0.3);
  return Math.min(exponential + jitter, 30_000);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function describeHttpError(status: number, body: string | undefined): string {
  if (status === 401 || status === 403) {
    return `Hilma API hylkäsi pyynnön (HTTP ${status}). Tarkista Ocp-Apim-Subscription-Key ja että avp-read-tilaus on voimassa.`;
  }
  if (status === 404) return 'Hilma API: pyydettyä resurssia ei löytynyt (HTTP 404).';
  if (status === 429) return 'Hilma API: pyyntöraja ylittyi (HTTP 429).';
  const snippet = body ? body.replace(/\s+/g, ' ').slice(0, 300) : '';
  return `Hilma API -virhe (HTTP ${status})${snippet ? `: ${snippet}` : ''}`;
}

export class HilmaClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: HilmaClientOptions) {
    if (!options.apiKey) throw new Error('Hilma API -avain puuttuu (HILMA_API_KEY).');
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? HILMA_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxRetries = options.maxRetries ?? 4;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** POST /avp/eformnotices/docs/search */
  async searchNotices(request: HilmaSearchRequest = {}): Promise<SearchResponse> {
    const body: HilmaSearchRequest = {
      search: '*',
      count: true,
      ...request,
    };
    return this.request<SearchResponse>(HILMA_SEARCH_PATH, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /** Pages through search results using skip/top until exhausted or maxPages reached. */
  async searchAll(
    request: HilmaSearchRequest = {},
    options: SearchAllOptions = {},
  ): Promise<{ total?: number; scanned: number; pages: number }> {
    const pageSize = options.pageSize ?? 100;
    const maxPages = options.maxPages ?? 100;
    let skip = request.skip ?? 0;
    let total: number | undefined;
    let scanned = 0;
    let pages = 0;

    while (pages < maxPages) {
      const page = await this.searchNotices({ ...request, top: pageSize, skip, count: true });
      total ??= page['@odata.count'];
      const items = page.value ?? [];
      scanned += items.length;
      if (options.onPage) await options.onPage(page, pages);
      pages += 1;
      if (items.length < pageSize) break;
      skip += items.length;
      if (total !== undefined && skip >= total) break;
    }

    return { total, scanned, pages };
  }

  /** GET /avp-eforms/external-read/v1/notice/{noticeId} */
  async getNotice(noticeId: string | number): Promise<HilmaNoticeDetail> {
    const path = `${HILMA_EFORMS_NOTICE_PATH}/${encodeURIComponent(String(noticeId))}`;
    return this.request<HilmaNoticeDetail>(path, { method: 'GET' });
  }

  /** Fetches a notice and decodes the Base64 eForms XML. */
  async getNoticeXml(noticeId: string | number): Promise<{ detail: HilmaNoticeDetail; xml: string }> {
    const detail = await this.getNotice(noticeId);
    const url = `${this.baseUrl}${HILMA_EFORMS_NOTICE_PATH}/${noticeId}`;
    if (typeof detail.eForm !== 'string' || detail.eForm.trim().length === 0) {
      throw new HilmaApiError('Ilmoituksella ei ole eForm XML -sisältöä.', { status: 422, url });
    }
    const xml = Buffer.from(detail.eForm, 'base64').toString('utf8');
    if (!xml.includes('<')) {
      throw new HilmaApiError('eForm-sisältö ei näytä XML-dokumentilta.', { status: 422, url });
    }
    return { detail, xml };
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          ...init,
          headers: {
            Accept: 'application/json',
            'Ocp-Apim-Subscription-Key': this.apiKey,
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...(init.headers as Record<string, string> | undefined),
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        lastError = error;
        if (attempt < this.maxRetries) {
          await this.sleep(backoffDelay(this.retryBaseDelayMs, attempt));
          continue;
        }
        break;
      }

      if (response.ok) {
        const text = await response.text();
        if (!text) return {} as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new HilmaApiError('Hilma API palautti virheellistä JSONia.', {
            status: response.status,
            body: text.slice(0, 500),
            url,
          });
        }
      }

      const body = await response.text().catch(() => '');
      const error = new HilmaApiError(describeHttpError(response.status, body), {
        status: response.status,
        body: body.slice(0, 2000),
        url,
      });
      if (!error.isRetryable) throw error;

      lastError = error;
      if (attempt < this.maxRetries) {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
        await this.sleep(retryAfter ?? backoffDelay(this.retryBaseDelayMs, attempt));
      }
    }

    if (lastError instanceof HilmaApiError) throw lastError;
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new HilmaApiError(`Hilma API -pyyntö epäonnistui: ${message}`, { status: 0, url });
  }
}
