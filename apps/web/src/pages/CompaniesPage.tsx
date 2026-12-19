import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchCompanies } from '../api/client';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { RANK_GRADIENTS } from '../lib/charts';
import { formatDate, formatEur } from '../lib/format';
import { MIN_SEARCH_LENGTH, SEARCH_DEBOUNCE_MS, effectiveSearchTerm } from '../lib/search';

const SORT_OPTIONS = [
  { value: 'recent', label: 'Viimeisin voitto' },
  { value: 'wins', label: 'Voittoja (12 kk)' },
  { value: 'value', label: 'Ilmoitettu arvo (12 kk)' },
] as const;

export function CompaniesPage() {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<string>('recent');
  const trimmedSearch = search.trim();
  const debouncedSearch = useDebouncedValue(trimmedSearch, SEARCH_DEBOUNCE_MS);
  const effectiveSearch = effectiveSearchTerm(debouncedSearch);
  const searchTooShort = trimmedSearch.length > 0 && trimmedSearch.length < MIN_SEARCH_LENGTH;

  const query = useInfiniteQuery({
    queryKey: ['companies', effectiveSearch, sort],
    queryFn: ({ pageParam, signal }) =>
      fetchCompanies(
        {
          q: effectiveSearch || undefined,
          sort,
          limit: 24,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          IT-yritysten voitot julkisissa hankinnoissa
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          Seuraa Hilma-jälki-ilmoituksia ja yritysten viimeaikaisia kilpailutusvoittoja. Yhteenvedot on
          tuotettu tekoälyllä, ja ne perustuvat julkisiin ilmoituksiin.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="w-full sm:max-w-md">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Hae yrityksen nimellä tai Y-tunnuksella…"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />
          {searchTooShort && (
            <p className="mt-1 text-xs text-slate-500">
              Kirjoita vähintään {MIN_SEARCH_LENGTH} merkkiä hakeaksesi.
            </p>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Järjestys
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm shadow-sm outline-none focus:border-indigo-500"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {total !== undefined && (
          <span className="text-xs text-slate-500 sm:ml-auto">{total} yritystä</span>
        )}
      </div>

      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState
          message={query.error instanceof Error ? query.error.message : 'Lataus epäonnistui'}
          onRetry={() => query.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="Yrityksiä ei löytynyt"
          description="Kokeile toista hakusanaa tai tyhjennä haku."
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((company, index) => {
              const accent = RANK_GRADIENTS[index % RANK_GRADIENTS.length];
              return (
                <Link
                  key={company.companyId}
                  to={`/yritys/${encodeURIComponent(company.companyId)}`}
                  className="group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 pt-5 shadow-sm transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md"
                >
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-0 h-1"
                    style={{ background: `linear-gradient(90deg, ${accent.from}, ${accent.to})` }}
                  />
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="font-semibold text-slate-900 group-hover:text-indigo-700">
                      {company.name}
                    </h2>
                    {company.businessId && (
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700"
                        style={{ backgroundColor: `${accent.from}1a` }}
                      >
                        {company.businessId}
                      </span>
                    )}
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                    <div
                      className="rounded-xl border px-3 py-2"
                      style={{
                        backgroundColor: `${accent.from}1a`,
                        borderColor: `${accent.from}40`,
                      }}
                    >
                      <dt className="text-xs font-bold text-slate-700">Voittoja 12 kk</dt>
                      <dd className="mt-0.5 text-lg font-bold leading-tight text-slate-900">
                        {company.winCount12m}
                      </dd>
                    </div>
                    <div
                      className="rounded-xl border px-3 py-2"
                      style={{
                        backgroundColor: `${accent.to}1a`,
                        borderColor: `${accent.to}40`,
                      }}
                    >
                      <dt className="text-xs font-bold text-slate-700">Ilmoitettu arvo 12 kk</dt>
                      <dd className="mt-0.5 text-lg font-bold leading-tight text-slate-900">
                        {formatEur(company.totalValue12mEur)}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-2.5 text-xs text-slate-600">
                    <span className="font-bold text-slate-700">Viimeisin voitto:</span>{' '}
                    {formatDate(company.lastWinAt)}
                  </p>
                  {company.summarySnippet && (
                    <p className="mt-3 line-clamp-4 text-xs leading-relaxed text-slate-600">
                      {company.summarySnippet}
                    </p>
                  )}
                </Link>
              );
            })}
          </div>
          {query.hasNextPage && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => query.fetchNextPage()}
                disabled={query.isFetchingNextPage}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50"
              >
                {query.isFetchingNextPage ? 'Ladataan…' : 'Näytä lisää'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
