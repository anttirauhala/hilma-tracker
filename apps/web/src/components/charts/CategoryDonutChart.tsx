import { useState } from 'react';
import type { DashboardCategoryItem } from '@hilma/core/types';
import { categoryColor } from '../../lib/charts';
import { formatEur, formatEurCompact, formatNumber } from '../../lib/format';

const RADIUS = 68;
const STROKE = 26;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function CategoryDonutChart({ categories }: { categories: DashboardCategoryItem[] }) {
  const [activeId, setActiveId] = useState<string | null>(null);

  const totalValueEur = categories.reduce((sum, item) => sum + item.totalValueEur, 0);
  const useValue = totalValueEur > 0;
  const sumOf = (item: DashboardCategoryItem) => (useValue ? item.totalValueEur : item.awardCount);
  const total = categories.reduce((sum, item) => sum + sumOf(item), 0);
  const segmentsInput = categories.filter((item) => sumOf(item) > 0);

  if (total <= 0 || segmentsInput.length === 0) {
    return <p className="mt-4 text-sm text-slate-500">Ei toimialadataa valitulla ajanjaksolla.</p>;
  }

  const gap = segmentsInput.length > 1 ? 2.2 : 0;
  let accumulated = 0;
  const segments = segmentsInput.map((item) => {
    const share = sumOf(item) / total;
    const arcLength = share * CIRCUMFERENCE;
    const visibleLength = Math.max(arcLength - gap, 0.8);
    const segment = {
      item,
      share,
      dasharray: `${visibleLength} ${CIRCUMFERENCE - visibleLength}`,
      offset: CIRCUMFERENCE - accumulated,
    };
    accumulated += arcLength;
    return segment;
  });

  return (
    <div className="mt-4 flex flex-col items-center gap-4">
      <svg
        viewBox="0 0 200 200"
        className="h-40 w-40 shrink-0"
        role="img"
        aria-label="Sopimusarvojen jakauma IT-toimialoittain"
      >
        <circle cx={100} cy={100} r={RADIUS} fill="none" stroke="#f1f5f9" strokeWidth={STROKE} />
        <g transform="rotate(-90 100 100)">
          {segments.map(({ item, dasharray, offset }) => {
            const color = categoryColor(item.id);
            const active = activeId === item.id;
            return (
              <circle
                key={item.id}
                cx={100}
                cy={100}
                r={RADIUS}
                fill="none"
                stroke={color.hex}
                strokeWidth={active ? STROKE + 5 : STROKE}
                strokeDasharray={dasharray}
                strokeDashoffset={offset}
                className="cursor-default transition-all duration-300"
                onMouseEnter={() => setActiveId(item.id)}
                onMouseLeave={() => setActiveId(null)}
              >
                <title>
                  {`${item.labelFi}: ${useValue ? formatEur(item.totalValueEur) : `${item.awardCount} voittoa`}`}
                </title>
              </circle>
            );
          })}
        </g>
        <text x={100} y={97} textAnchor="middle" className="fill-slate-900 text-[17px] font-bold">
          {useValue ? formatEurCompact(totalValueEur) : formatNumber(total)}
        </text>
        <text x={100} y={115} textAnchor="middle" className="fill-slate-500 text-[10px]">
          {useValue ? '12 kk arvo' : 'voittoa 12 kk'}
        </text>
      </svg>
      <ul className="w-full min-w-0 flex-1 space-y-2.5">
        {segments.map(({ item, share }) => {
          const color = categoryColor(item.id);
          const active = activeId === item.id;
          return (
            <li
              key={item.id}
              className={`flex items-start gap-2.5 rounded-lg px-2 py-1 transition-colors ${
                active ? 'bg-slate-50' : ''
              }`}
              onMouseEnter={() => setActiveId(item.id)}
              onMouseLeave={() => setActiveId(null)}
            >
              <span
                className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: color.hex }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="truncate text-sm text-slate-700">{item.labelFi}</p>
                  <p className="shrink-0 text-sm font-semibold text-slate-900">
                    {useValue ? formatEurCompact(item.totalValueEur) : `${item.awardCount} kpl`}
                  </p>
                </div>
                <p className="text-[11px] text-slate-500">
                  {share > 0 && share < 0.01 ? '<1' : Math.round(share * 100)} % · {item.awardCount}{' '}
                  voittoa
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}