import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { fetchMeta } from '../api/client';
import { ErrorState, LoadingState } from '../components/States';
import { categoryColor, RANK_GRADIENTS } from '../lib/charts';
import { formatDateTime } from '../lib/format';

interface CardAccent {
  from: string;
  to: string;
}

function InfoCard({
  title,
  accent,
  children,
}: {
  title: string;
  accent: CardAccent;
  children: ReactNode;
}) {
  return (
    <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 pt-6 shadow-sm">
      <span
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-1"
        style={{ background: `linear-gradient(90deg, ${accent.from}, ${accent.to})` }}
      />
      <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
        <span
          aria-hidden="true"
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: accent.from }}
        />
        {title}
      </h2>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-slate-600">{children}</div>
    </section>
  );
}

export function AboutPage() {
  const query = useQuery({ queryKey: ['meta'], queryFn: fetchMeta, staleTime: 300_000 });
  const meta = query.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Tietoa palvelusta</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          Hankinta Tracker seuraa Suomen julkisten hankintojen jälki-ilmoituksia Hilma-rajapinnasta ja
          nostaa esiin erityisesti IT-toimialan voittoja ja avoimia kilpailutuksia. Yrityksille
          muodostetaan tekoälyllä yhteenveto viimeaikaisista voitoista.
        </p>
      </div>

      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState
          message={query.error instanceof Error ? query.error.message : 'Tietojen lataus epäonnistui'}
          onRetry={() => query.refetch()}
        />
      ) : meta ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <InfoCard title="Tietolähde" accent={RANK_GRADIENTS[0]}>
              <p>
                Tiedot tulevat{' '}
                <a
                  className="text-indigo-700 hover:underline"
                  href={meta.source.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Hilma-palvelusta (hankintailmoitukset.fi)
                </a>
                . Käytössä ovat eForms-muotoiset jälki-ilmoitukset (ContractAwardNotices), joista
                poimitaan voittajat, ostajat, arvot ja CPV-koodit.
              </p>
              <p>{meta.source.attribution}</p>
            </InfoCard>

            <InfoCard title="Päivitys ja kattavuus" accent={RANK_GRADIENTS[3]}>
              <p>
                Viimeisin onnistunut haku:{' '}
                <span className="font-medium text-slate-800">
                  {formatDateTime(meta.lastSync?.lastSuccessfulAt)}
                </span>
              </p>
              {meta.lastSync?.lastSyncTo && (
                <p>Haun yläraja: {formatDateTime(meta.lastSync.lastSyncTo)}</p>
              )}
              <p>
                Haku ajetaan neljä kertaa vuorokaudessa ja uudet ilmoitukset käsitellään
                tietokantaan. Alkuperäiset ilmoitukset säilytetään raakamuodossa uudelleenkäsittelyä
                varten.
              </p>
            </InfoCard>

            <InfoCard title="Tekoäly-yhteenvedot" accent={RANK_GRADIENTS[1]}>
              <p>
                Yritysten yhteenvedot generoidaan Amazon Bedrock -palvelun kielimallilla (malli:{' '}
                <span className="font-mono text-xs text-slate-700">{meta.modelId}</span>) kerran
                vuorokaudessa niille yrityksille, joiden voittotiedot ovat muuttuneet.
              </p>
              <p>
                Malli saa syötteekseen ainoastaan koostetut fakta- ja laskentatiedot, ja sen ohjeistus
                kieltää keksimästä tietoja. Yhteenvedot voivat silti sisältää virheitä: tarkista
                tiedot aina alkuperäisestä Hilma-ilmoituksesta.
              </p>
            </InfoCard>

            <InfoCard title="Rajoitukset" accent={RANK_GRADIENTS[5]}>
              <ul className="list-disc space-y-1 pl-5">
                <li>Mukana ovat vain eForms-jälki-ilmoitukset, ei vanhoja ei-eForms-ilmoituksia.</li>
                <li>
                  Arvot ovat ilmoitettuja tarjous-/sopimusarvoja, eivät toteutuneita kuluja. Osa
                  arvoista voi puuttua kokonaan.
                </li>
                <li>
                  Avoimet-välilehti listaa vain tällä hetkellä avoimet eForms-muotoiset
                  ContractNotices-ilmoitukset, joiden CPV-koodit osuvat IT-watchlistiin.
                </li>
                <li>
                  Konsortion jokainen jäsen näkyy voittajana, joten konsortiovoitot voivat näkyä
                  usealla yrityksellä.
                </li>
                <li>
                  Yritykset ryhmitellään ensisijaisesti Y-tunnuksen perusteella; ilman tunnusta
                  olevat yritykset ryhmitellään nimen perusteella.
                </li>
              </ul>
            </InfoCard>
          </div>

          <InfoCard title="Seurattavat IT-toimialat (CPV)" accent={RANK_GRADIENTS[2]}>
            <ul className="grid gap-2 sm:grid-cols-2">
              {meta.watchlist.categories.map((category) => {
                const color = categoryColor(category.id);
                return (
                  <li
                    key={category.id}
                    className="rounded-xl border p-3"
                    style={{
                      backgroundColor: `${color.from}14`,
                      borderColor: `${color.from}40`,
                    }}
                  >
                    <p className="flex items-center gap-2 text-sm font-medium text-slate-800">
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: color.hex }}
                      />
                      {category.labelFi}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-600">{category.descriptionFi}</p>
                  </li>
                );
              })}
            </ul>
            <p className="pt-1 text-xs text-slate-500">
              CPV-prefixit: <span className="font-mono">{meta.watchlist.cpvPrefixes.join(', ')}</span>
            </p>
          </InfoCard>
        </>
      ) : null}
    </div>
  );
}
