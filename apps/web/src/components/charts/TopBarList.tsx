import { Link } from 'react-router-dom';
import { RANK_GRADIENTS } from '../../lib/charts';
import { formatEurCompact } from '../../lib/format';

export interface TopBarItem {
  id: string;
  label: string;
  value: number;
  secondary?: string;
  href?: string;
}

export function TopBarList({
  items,
  emptyLabel = 'Ei dataa valitulla ajanjaksolla.',
}: {
  items: TopBarItem[];
  emptyLabel?: string;
}) {
  if (items.length === 0) {
    return <p className="text-sm text-slate-500">{emptyLabel}</p>;
  }
  const max = Math.max(...items.map((item) => item.value), 1);
  return (
    <ol className="space-y-4">
      {items.map((item, index) => {
        const gradient = RANK_GRADIENTS[index % RANK_GRADIENTS.length];
        const widthPct = item.value > 0 ? Math.max((item.value / max) * 100, 4) : 2;
        const content = (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[11px] font-bold text-white"
                  style={{ background: `linear-gradient(135deg, ${gradient.from}, ${gradient.to})` }}
                >
                  {index + 1}
                </span>
                <span className="truncate text-sm font-medium text-slate-800">{item.label}</span>
              </span>
              <span className="shrink-0 text-sm font-semibold text-slate-900">
                {formatEurCompact(item.value)}
              </span>
            </div>
            <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="chart-grow h-full rounded-full"
                style={{
                  width: `${widthPct}%`,
                  background: `linear-gradient(90deg, ${gradient.from}, ${gradient.to})`,
                  animationDelay: `${index * 70}ms`,
                }}
              />
            </div>
            {item.secondary && <p className="mt-1 text-[11px] text-slate-500">{item.secondary}</p>}
          </>
        );
        return (
          <li key={item.id}>
            {item.href ? (
              <Link to={item.href} className="-m-1 block rounded-lg p-1 transition hover:bg-slate-50">
                {content}
              </Link>
            ) : (
              <div>{content}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}