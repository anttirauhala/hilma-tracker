import type {
  AwardsResponse,
  CompaniesResponse,
  CompanyDetailResponse,
  DashboardResponse,
  MetaResponse,
  OpenNoticesResponse,
} from '@hilma/core/types';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, signal });
  if (!response.ok) {
    let message = `Pyyntö epäonnistui (HTTP ${response.status})`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as T;
}

export function fetchCompanies(
  params: {
    q?: string;
    sort?: string;
    limit?: number;
    cursor?: string | null;
  },
  signal?: AbortSignal,
): Promise<CompaniesResponse> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.sort) search.set('sort', params.sort);
  if (params.limit) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  const query = search.toString();
  return getJson(`/api/companies${query ? `?${query}` : ''}`, signal);
}

export function fetchCompany(companyId: string): Promise<CompanyDetailResponse> {
  return getJson(`/api/companies/${encodeURIComponent(companyId)}`);
}

export function fetchAwards(
  params: {
    q?: string;
    category?: string;
    cpv?: string;
    from?: string;
    to?: string;
    limit?: number;
    cursor?: string | null;
  },
  signal?: AbortSignal,
): Promise<AwardsResponse> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.category) search.set('category', params.category);
  if (params.cpv) search.set('cpv', params.cpv);
  if (params.from) search.set('from', params.from);
  if (params.to) search.set('to', params.to);
  if (params.limit) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  const query = search.toString();
  return getJson(`/api/awards${query ? `?${query}` : ''}`, signal);
}

export function fetchOpenNotices(
  params: {
    q?: string;
    category?: string;
    cpv?: string;
    sort?: string;
    limit?: number;
    cursor?: string | null;
  },
  signal?: AbortSignal,
): Promise<OpenNoticesResponse> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.category) search.set('category', params.category);
  if (params.cpv) search.set('cpv', params.cpv);
  if (params.sort) search.set('sort', params.sort);
  if (params.limit) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  const query = search.toString();
  return getJson(`/api/open-notices${query ? `?${query}` : ''}`, signal);
}

export function fetchDashboard(): Promise<DashboardResponse> {
  return getJson('/api/dashboard');
}

export function fetchMeta(): Promise<MetaResponse> {
  return getJson('/api/meta');
}
