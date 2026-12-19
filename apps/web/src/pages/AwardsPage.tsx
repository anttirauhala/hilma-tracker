import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchAwards } from '../api/client';
import { RecentAwardCard } from '../components/RecentAwardCard';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { IT_CATEGORIES } from '../lib/format';
import { MIN_SEARCH_LENGTH, SEARCH_DEBOUNCE_MS, effectiveSearchTerm } from '../lib/search';

export function AwardsPage() {
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const trimmedSearch = search.trim();
  const debouncedSearch = useDebouncedValue(trimmedSearch, SEARCH_DEBOUNCE_MS);
  const effectiveSearch = effectiveSearchTerm(debouncedSearch);
  const searchTooShort = trimmedSearch.length > 0 && trimmedSearch.length < MIN_SEARCH_LENGTH;

  const query = useInfiniteQuery({
    queryKey: ['awards', category, effectiveSearch],
    queryFn: ({ pageParam, signal }) =>
      fetchAwards(
        {
          category: category || undefined,
          q: effectiveSearch || undefined,
          limit: 30,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
  });

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Viimeisimmät IT-voitot</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          Uusimmat Hilma-jälki-ilmoituksiin merkityt IT-toimialan kilpailutusvoitot. Voit suodattaa
          toimialan ja vapaan tekstin mukaan.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="w-full sm:max-w-md">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Hae ostajaa, otsikkoa, yritystä tai CPV-koodia…"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />
          {searchTooShort && (
            <p className="mt-1 text-xs text-slate-500">
              Kirjoita vähintään {MIN_SEARCH_LENGTH} merkkiä hakeaksesi.
            </p>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Toimiala
          <select
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm shadow-sm outline-none focus:border-indigo-500"
          >
            <option value="">Kaikki IT-toimialat</option>
            {IT_CATEGORIES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.labelFi}
              </option>
            ))}
          </select>
        </label>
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
          title="Voittoja ei löytynyt"
          description="Kokeile laajentaa hakua tai valita toinen toimiala. Uusia voittoja päivitetään useita kertoja päivässä."
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((award) => (
              <RecentAwardCard key={`${award.noticeId}-${award.awardKey}`} award={award} />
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
