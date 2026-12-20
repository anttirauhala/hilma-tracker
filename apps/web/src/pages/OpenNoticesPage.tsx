import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchOpenNotices } from '../api/client';
import { OpenNoticeCard } from '../components/OpenNoticeCard';
import { SearchField } from '../components/SearchField';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { IT_CATEGORIES } from '../lib/format';
import { MIN_SEARCH_LENGTH, SEARCH_DEBOUNCE_MS, effectiveSearchTerm } from '../lib/search';

const SORT_OPTIONS = [
  { value: 'deadline', label: 'Lähin määräaika' },
  { value: 'published', label: 'Uusin julkaisu' },
  { value: 'value', label: 'Suurin ilmoitettu arvo' },
] as const;

export function OpenNoticesPage() {
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState<string>('deadline');
  const [search, setSearch] = useState('');
  const trimmedSearch = search.trim();
  const debouncedSearch = useDebouncedValue(trimmedSearch, SEARCH_DEBOUNCE_MS);
  const effectiveSearch = trimmedSearch ? effectiveSearchTerm(debouncedSearch) : '';
  const searchTooShort = trimmedSearch.length > 0 && trimmedSearch.length < MIN_SEARCH_LENGTH;

  const query = useInfiniteQuery({
    queryKey: ['open-notices', category, effectiveSearch, sort],
    queryFn: ({ pageParam, signal }) =>
      fetchOpenNotices(
        {
          category: category || undefined,
          q: effectiveSearch || undefined,
          sort,
          limit: 30,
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
          Avoimet IT-kilpailutukset
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          Tällä hetkellä avoimet Hilma-hankintailmoitukset, joiden jättöaika on tulevaisuudessa.
          Lista sisältää vain IT-toimialan eForms-kilpailutukset.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Hae ostajaa, otsikkoa tai CPV-koodia…"
          hint={
            searchTooShort
              ? `Kirjoita vähintään ${MIN_SEARCH_LENGTH} merkkiä hakeaksesi.`
              : undefined
          }
        />
        <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
          <label className="flex w-full items-center gap-2 text-sm text-slate-600 sm:w-auto">
            <span className="hidden sm:inline">Toimiala</span>
            <select
              aria-label="Toimiala"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm shadow-sm outline-none focus:border-indigo-500 sm:w-auto"
            >
              <option value="">Kaikki IT-toimialat</option>
              {IT_CATEGORIES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.labelFi}
                </option>
              ))}
            </select>
          </label>
          <label className="flex w-full items-center gap-2 text-sm text-slate-600 sm:w-auto">
            <span className="hidden sm:inline">Järjestys</span>
            <select
              aria-label="Järjestys"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm shadow-sm outline-none focus:border-indigo-500 sm:w-auto"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {total !== undefined && (
            <span className="text-xs text-slate-500">{total} avointa kilpailutusta</span>
          )}
        </div>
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
          title="Avoimia kilpailutuksia ei löytynyt"
          description="Kokeile laajentaa hakua tai valita toinen toimiala. Avoimia kilpailutuksia päivitetään useita kertoja päivässä."
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((notice) => (
              <OpenNoticeCard key={notice.noticeId} notice={notice} />
            ))}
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
