import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fetchDashboard } from '../api/client';
import { RecentAwardCard } from '../components/RecentAwardCard';
import { CategoryDonutChart } from '../components/charts/CategoryDonutChart';
import { MonthlyValueChart } from '../components/charts/MonthlyValueChart';
import { TopBarList } from '../components/charts/TopBarList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { formatEur, formatEurCompact, formatNumber } from '../lib/format';

const KPI_ACCENTS = {
  indigo: 'from-indigo-500 to-violet-500',
  violet: 'from-violet-500 to-fuchsia-500',
  emerald: 'from-emerald-500 to-teal-500',
  amber: 'from-amber-500 to-orange-400',
} as const;

type KpiAccent = keyof typeof KPI_ACCENTS;

function KpiCard({
  label,
  value,
  hint,
  accent,
  children,
}: {
  label: string;
  value: string;
  hint?: string;
  accent: KpiAccent;
  children?: ReactNode;
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:shadow-md">
      <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${KPI_ACCENTS[accent]}`} />
      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
      {children}
    </div>
  );
}

function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(...values, 1);
  return (
    <div className="mt-3 flex h-10 items-end gap-1" aria-hidden="true">
      {values.map((value, index) => (
        <span
          key={index}
          className="chart-rise flex-1 rounded-sm bg-gradient-to-t from-indigo-500 to-violet-400"
          style={{
            height: `${Math.max((value / max) * 100, 4)}%`,
            animationDelay: `${index * 35}ms`,
          }}
        />
      ))}
    </div>
  );
}

export function DashboardPage() {
  const dashboardQuery = useQuery({
    queryKey: ['dashboard'],
    queryFn: fetchDashboard,
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  if (dashboardQuery.isLoading) return <LoadingState label="Ladataan dashboardia…" />;
  if (dashboardQuery.isError) {
    return (
      <ErrorState
        message={
          dashboardQuery.error instanceof Error ? dashboardQuery.error.message : 'Lataus epäonnistui'
        }
        onRetry={() => dashboardQuery.refetch()}
      />
    );
  }
  const data = dashboardQuery.data;
  if (!data) return null;

  const { totals } = data;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">Markkinakatsaus</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Julkisten IT-hankintojen arvot, toimialat ja voittajat viimeisen 12 kuukauden ajalta
          </p>
        </div>
        <span className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-sm ring-1 ring-slate-200">
          {formatNumber(totals.awardCount)} voittoa · {formatNumber(totals.companyCount)} yritystä
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Sopimusarvo 12 kk"
          value={formatEur(totals.totalValueEur)}
          hint={`Keskiarvo ${formatEurCompact(totals.averageValueEur)} / voitto`}
          accent="indigo"
        >
          <Sparkline values={data.monthly.map((month) => month.totalValueEur)} />
        </KpiCard>
        <KpiCard
          label="Voittoja 12 kk"
          value={formatNumber(totals.awardCount)}
          hint={`Arvo ilmoitettu ${formatNumber(totals.valuedAwardCount)}/${formatNumber(totals.awardCount)} voitolle`}
          accent="violet"
        />
        <KpiCard
          label="Ostajia 12 kk"
          value={formatNumber(totals.buyerCount)}
          hint={`${formatNumber(totals.companyCount)} voittajayritystä`}
          accent="emerald"
        />
        <KpiCard
          label="Viimeiset 30 vrk"
          value={`${formatNumber(totals.recent30d.awardCount)} voittoa`}
          hint={`${formatEurCompact(totals.recent30d.totalValueEur)} · ${formatNumber(
            totals.recent30d.companyCount,
          )} yritystä`}
          accent="amber"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Sopimusarvot kuukausittain</h2>
              <p className="text-xs text-slate-500">Ilmoitettu EUR-arvo, viimeiset 12 kuukautta</p>
            </div>
            <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700">
              {formatEurCompact(totals.totalValueEur)} yhteensä
            </span>
          </div>
          <div className="mt-4">
            <MonthlyValueChart data={data.monthly} />
          </div>
        </section>

        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">Toimialajakauma</h2>
          <p className="text-xs text-slate-500">Sopimusarvon jakauma IT-toimialoittain</p>
          <CategoryDonutChart categories={data.categories} />
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">Suurimmat ostajat</h2>
          <p className="text-xs text-slate-500">Ilmoitettu sopimusarvo 12 kk</p>
          <div className="mt-4">
            <TopBarList
              items={data.topBuyers.map((buyer) => ({
                id: buyer.name,
                label: buyer.name,
                value: buyer.totalValueEur,
                secondary: `${formatNumber(buyer.awardCount)} voittoa`,
              }))}
            />
          </div>
        </section>
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Menestyneimmät yritykset</h2>
              <p className="text-xs text-slate-500">Ilmoitettu sopimusarvo 12 kk</p>
            </div>
            <Link to="/yritykset" className="shrink-0 text-xs font-medium text-indigo-700 hover:underline">
              Kaikki yritykset →
            </Link>
          </div>
          <div className="mt-4">
            <TopBarList
              items={data.topCompanies.map((company) => ({
                id: company.companyId,
                label: company.name,
                value: company.totalValueEur,
                secondary: `${formatNumber(company.awardCount)} voittoa`,
                href: `/yritys/${encodeURIComponent(company.companyId)}`,
              }))}
            />
          </div>
        </section>
      </div>

      <section className="rounded-3xl border border-slate-200 bg-slate-100/80 p-4 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-2 px-1">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Viimeiset 30 päivää</h2>
            <p className="text-xs text-slate-500">
              {formatNumber(totals.recent30d.awardCount)} voittoa ·{' '}
              {formatEurCompact(totals.recent30d.totalValueEur)} ·{' '}
              {formatNumber(totals.recent30d.companyCount)} yritystä
            </p>
          </div>
          <Link to="/voitot" className="text-sm font-medium text-indigo-700 hover:underline">
            Näytä kaikki voitot →
          </Link>
        </div>

        <div className="mt-4">
          {data.recentAwards.length === 0 ? (
            <EmptyState
              title="Ei uusia voittoja 30 päivään"
              description="Uudet Hilma-ilmoitukset päivittyvät useita kertoja vuorokaudessa."
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.recentAwards.map((award) => (
                <RecentAwardCard key={`${award.noticeId}-${award.awardKey}`} award={award} />
              ))}
            </div>
          )}
        </div>

        {totals.recent30d.awardCount > data.recentAwards.length && (
          <p className="mt-4 text-center text-xs text-slate-500">
            Näytetään {data.recentAwards.length} tuoreinta; 30 päivän sisällä on yhteensä{' '}
            {formatNumber(totals.recent30d.awardCount)} voittoa.{' '}
            <Link to="/voitot" className="text-indigo-700 hover:underline">
              Selaa kaikkia →
            </Link>
          </p>
        )}
      </section>

      <p className="text-center text-[11px] text-slate-400">
        Luvut perustuvat Hilma-jälki-ilmoitusten ilmoitettuihin arvoihin; osalta voitoista arvo voi
        puuttua tai olla muu kuin EUR.
      </p>
    </div>
  );
}