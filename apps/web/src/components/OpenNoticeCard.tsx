import { primaryItCategory } from '@hilma/core/config';
import type { OpenNoticeRecord } from '@hilma/core/types';
import { categoryColor } from '../lib/charts';
import { categoryLabel, formatDate, formatDateTime, formatEur } from '../lib/format';

function deadlineTextClass(deadline: string): string {
  const deadlineMs = Date.parse(deadline);
  if (!Number.isFinite(deadlineMs)) return 'text-slate-700';
  const hoursLeft = (deadlineMs - Date.now()) / 3_600_000;
  if (hoursLeft <= 72) return 'text-rose-700';
  if (hoursLeft <= 7 * 24) return 'text-amber-700';
  return 'text-slate-700';
}

export function OpenNoticeCard({ notice }: { notice: OpenNoticeRecord }) {
  const title = notice.titleFi ?? notice.titleEn ?? `Kilpailutus ${notice.noticeId}`;
  const categoryId = notice.cpvCategory ?? primaryItCategory(notice.cpvCodes ?? []);
  const color = categoryColor(categoryId);
  const label = categoryLabel(categoryId);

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
          <span className="shrink-0 text-xs text-slate-500">{formatDate(notice.publishedDate)}</span>
        </div>

        <a
          href={notice.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 line-clamp-2 text-sm font-semibold leading-snug text-slate-900 hover:text-indigo-700 hover:underline"
        >
          {title}
        </a>

        <div className="mt-2 space-y-0.5 text-xs text-slate-600">
          <p className="line-clamp-1">Ostaja: {notice.buyer?.name ?? 'Tuntematon ostaja'}</p>
          <p className={deadlineTextClass(notice.deadline)}>
            <span className="font-medium">Määräaika:</span> {formatDateTime(notice.deadline)}
          </p>
        </div>

        <div className="mt-auto flex flex-wrap items-end justify-between gap-2 pt-4">
          <div>
            <p className="text-[11px] font-medium text-slate-500">Ilmoitettu arvo</p>
            <p className="text-base font-bold tracking-tight text-slate-900">
              {formatEur(notice.estimatedValue)}
            </p>
            {notice.estimatedValue != null && notice.currency && (
              <p className="text-[11px] text-slate-500">{notice.currency}</p>
            )}
          </div>
          <a
            href={notice.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-medium text-indigo-700 hover:underline"
          >
            Hilma-ilmoitus ↗
          </a>
        </div>
      </div>
    </article>
  );
}
