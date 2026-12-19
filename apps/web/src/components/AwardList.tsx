import type { AwardRecord } from '@hilma/core/types';
import { categoryLabel, formatDate } from '../lib/format';
import { AwardValue } from './AwardValue';

export function AwardList({ awards }: { awards: AwardRecord[] }) {
  if (awards.length === 0) {
    return <p className="py-6 text-sm text-slate-500">Ei voittoja näytettävissä.</p>;
  }

  return (
    <ul className="divide-y divide-slate-100">
      {awards.map((award) => {
        const lotTitle = award.lotTitle ?? award.contract?.title;
        const title = award.noticeTitle ?? lotTitle ?? `Ilmoitus ${award.noticeId}`;
        const lotSubtitle =
          award.noticeTitle && lotTitle && lotTitle !== award.noticeTitle ? lotTitle : undefined;
        const category = categoryLabel(award.cpvCategory);
        return (
          <li key={`${award.noticeId}-${award.awardKey}`} className="py-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 sm:flex-1">
                <a
                  href={award.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="break-words font-medium text-indigo-700 hover:underline"
                >
                  {title}
                </a>
                {lotSubtitle && <p className="mt-0.5 text-xs text-slate-500">{lotSubtitle}</p>}
                <p className="mt-0.5 text-sm text-slate-600">
                  {award.buyer?.name ?? 'Tuntematon ostaja'} ·{' '}
                  {formatDate(award.publicationDate ?? award.awardDate)}
                </p>
              </div>
              <div className="sm:text-right">
                <AwardValue award={award} variant="row" />
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
              {category && (
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                  {category}
                </span>
              )}
              {award.cpvCodes.slice(0, 3).map((code) => (
                <span key={code} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600">
                  {code}
                </span>
              ))}
              {(award.contract?.framework || award.frameworkValue || award.noticeFrameworkValue) && (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700">
                  Puitejärjestely
                </span>
              )}
              {award.company.role === 'member' && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">Konsortion jäsen</span>
              )}
            </div>

            {award.coWinners && award.coWinners.length > 1 && (
              <p className="mt-2 text-xs text-slate-500">
                Konsortio:{' '}
                {award.coWinners.map((party) => party.name ?? party.orgId ?? 'Tuntematon').join(', ')}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
