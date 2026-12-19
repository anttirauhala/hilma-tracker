import { primaryItCategory } from '@hilma/core/config';
import type { AwardRecord } from '@hilma/core/types';
import { Link } from 'react-router-dom';
import { categoryColor } from '../lib/charts';
import { categoryLabel, formatDate } from '../lib/format';
import { AwardValue } from './AwardValue';

export function RecentAwardCard({ award }: { award: AwardRecord }) {
  const lotTitle = award.lotTitle ?? award.contract?.title;
  const title = award.noticeTitle ?? lotTitle ?? `Ilmoitus ${award.noticeId}`;
  const lotSubtitle =
    award.noticeTitle && lotTitle && lotTitle !== award.noticeTitle ? lotTitle : undefined;
  const categoryId = award.cpvCategory ?? primaryItCategory(award.cpvCodes ?? []);
  const color = categoryColor(categoryId);
  const label = categoryLabel(categoryId);
  const date = award.publishedDate ?? award.publicationDate ?? award.awardDate;

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md">
      <div
        className="h-1.5 w-full"
        style={{ background: `linear-gradient(90deg, ${color.from}, ${color.to})` }}
      />
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-center justify-between gap-2">
          {label ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${color.chipClass}`}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color.hex }} />
              {label}
            </span>
          ) : (
            <span />
          )}
          <span className="shrink-0 text-xs text-slate-500">{formatDate(date)}</span>
        </div>

        <a
          href={award.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 line-clamp-2 text-sm font-semibold leading-snug text-slate-900 hover:text-indigo-700 hover:underline"
        >
          {title}
        </a>
        {lotSubtitle && (
          <p className="mt-1 line-clamp-1 text-[11px] font-medium text-slate-500">{lotSubtitle}</p>
        )}

        <div className="mt-2 space-y-0.5 text-xs text-slate-600">
          <p className="truncate">
            <Link
              to={`/yritys/${encodeURIComponent(award.companyId)}`}
              className="font-medium text-indigo-700 hover:underline"
            >
              {award.company.name ?? 'Tuntematon yritys'}
            </Link>
          </p>
          <p className="line-clamp-1">Ostaja: {award.buyer?.name ?? 'Tuntematon ostaja'}</p>
        </div>

        <div className="mt-auto flex flex-wrap items-end justify-between gap-2 pt-4">
          <div>
            <AwardValue award={award} variant="card" />
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {(award.contract?.framework || award.frameworkValue || award.noticeFrameworkValue) && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                Puitejärjestely
              </span>
            )}
            {award.company.role === 'member' && (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                Konsortio
              </span>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}