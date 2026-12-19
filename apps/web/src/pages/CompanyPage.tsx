import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ApiError, fetchCompany } from '../api/client';
import { AwardList } from '../components/AwardList';
import { ErrorState, LoadingState } from '../components/States';
import { SummaryText } from '../components/SummaryText';
import { categoryLabel, formatDate, formatDateTime, formatEur } from '../lib/format';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}

export function CompanyPage() {
  const params = useParams();
  const companyId = decodeURIComponent(params.companyId ?? '');
  const query = useQuery({
    queryKey: ['company', companyId],
    queryFn: () => fetchCompany(companyId),
    enabled: Boolean(companyId),
  });

  if (query.isLoading) return <LoadingState />;

  if (query.isError) {
    const isNotFound = query.error instanceof ApiError && query.error.status === 404;
    if (isNotFound) {
      return (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <p className="font-medium text-slate-800">Yritystä ei löytynyt.</p>
          <Link to="/yritykset" className="mt-2 inline-block text-sm text-indigo-700 hover:underline">
            Takaisin yrityslistaan
          </Link>
        </div>
      );
    }
    return (
      <ErrorState
        message={query.error instanceof Error ? query.error.message : 'Lataus epäonnistui'}
        onRetry={() => query.refetch()}
      />
    );
  }

  const data = query.data;
  if (!data) return null;
  const { company, awards } = data;

  return (
    <div className="space-y-6">
      <div>
        <Link to="/yritykset" className="text-sm text-indigo-700 hover:underline">
          ← Kaikki yritykset
        </Link>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{company.name}</h1>
          {(company.businessId ?? company.normalizedBusinessId) && (
            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
              {company.businessId ?? company.normalizedBusinessId}
            </span>
          )}
        </div>
        {company.aliases && company.aliases.length > 1 && (
          <p className="mt-1 text-xs text-slate-500">Myös nimillä: {company.aliases.join(', ')}</p>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Voittoja yhteensä" value={String(company.winCount ?? 0)} />
        <Stat label="Voittoja 12 kk" value={String(company.winCount12m ?? 0)} />
        <Stat label="Ilmoitettu arvo 12 kk" value={formatEur(company.totalValue12mEur)} />
        <Stat label="Viimeisin voitto" value={formatDate(company.lastWinAt)} />
        <Stat label="Ensimmäinen voitto" value={formatDate(company.firstWinAt)} />
      </div>

      <section className="rounded-xl border border-indigo-100 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Tekoälyn tuottama yhteenveto</h2>
          {company.summaryGeneratedAt && (
            <span className="text-xs text-slate-500">
              Muodostettu {formatDateTime(company.summaryGeneratedAt)}
            </span>
          )}
        </div>
        {company.summaryFi ? (
          <>
            <div className="mt-3">
              <SummaryText text={company.summaryFi} />
            </div>
            <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
              Yhteenveto on generoitu tekoälyllä (malli {company.summaryModelId ?? '–'}) Hilma-jälki-
              ilmoitusten perusteella. Tarkista tiedot aina alkuperäisistä ilmoituksista.
            </p>
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-600">
            Yhteenvetoa ei ole vielä muodostettu. Se syntyy seuraavassa päivittäisessä yhteenvetoajossa.
          </p>
        )}
      </section>

      {(company.buyersTop?.length ?? 0) > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">Yleisimmät ostajat</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {company.buyersTop?.map((buyer) => (
              <span
                key={buyer.name}
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-700"
              >
                {buyer.name} <span className="text-slate-400">· {buyer.count}</span>
              </span>
            ))}
          </div>
          {(company.cpvCategories?.length ?? 0) > 0 && (
            <>
              <h2 className="mt-5 text-base font-semibold text-slate-900">Toimialapainotus</h2>
              <div className="mt-2 flex flex-wrap gap-2">
                {company.cpvCategories?.map((categoryId) => (
                  <span
                    key={categoryId}
                    className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700"
                  >
                    {categoryLabel(categoryId) ?? categoryId}
                  </span>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Voitot ({awards.length})</h2>
        <div className="mt-2">
          <AwardList awards={awards} />
        </div>
      </section>
    </div>
  );
}
