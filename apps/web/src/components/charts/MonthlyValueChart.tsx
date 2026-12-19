import { useId, useState } from 'react';
import type { MonthlyContractValue } from '@hilma/core/types';
import { formatEur, formatEurCompact, monthShortLabelFi } from '../../lib/format';

const WIDTH = 720;
const HEIGHT = 280;
const MARGIN = { top: 28, right: 16, bottom: 44, left: 60 };

function niceCeiling(value: number): number {
  if (value <= 0) return 1000;
  const exponent = Math.floor(Math.log10(value));
  const fraction = value / 10 ** exponent;
  const niceFraction =
    fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return niceFraction * 10 ** exponent;
}

export function MonthlyValueChart({ data }: { data: MonthlyContractValue[] }) {
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hovered, setHovered] = useState<number | null>(null);

  const innerWidth = WIDTH - MARGIN.left - MARGIN.right;
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const baseline = MARGIN.top + innerHeight;
  const maxValue = Math.max(...data.map((item) => item.totalValueEur), 0);
  const axisMax = niceCeiling(maxValue);
  const ticks = 4;
  const slot = data.length > 0 ? innerWidth / data.length : innerWidth;
  const barWidth = Math.min(38, Math.max(12, slot * 0.56));
  const hoveredItem = hovered != null ? data[hovered] : undefined;
  const tooltipX =
    hovered != null
      ? Math.min(
          Math.max(MARGIN.left + slot * hovered + slot / 2 - 85, MARGIN.left),
          WIDTH - MARGIN.right - 170,
        )
      : 0;
  const tooltipY = hoveredItem
    ? Math.max(MARGIN.top, baseline - (hoveredItem.totalValueEur / axisMax) * innerHeight - 68)
    : 0;

  return (
    <div className="-mx-2 w-full max-w-full overflow-x-auto px-2 pb-1">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-auto w-full min-w-[560px] overflow-visible"
        role="img"
        aria-label="Sopimussarvo kuukausittain viimeisten 12 kuukauden aikana"
      >
      <defs>
        <linearGradient id={`bar-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#4f46e5" />
        </linearGradient>
        <linearGradient id={`bar-active-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#c084fc" />
          <stop offset="100%" stopColor="#7c3aed" />
        </linearGradient>
      </defs>

      {Array.from({ length: ticks + 1 }, (_, tick) => {
        const value = (axisMax / ticks) * tick;
        const y = baseline - (value / axisMax) * innerHeight;
        return (
          <g key={tick}>
            <line
              x1={MARGIN.left}
              y1={y}
              x2={WIDTH - MARGIN.right}
              y2={y}
              stroke={tick === 0 ? '#cbd5e1' : '#e2e8f0'}
              strokeWidth={1}
              strokeDasharray={tick === 0 ? undefined : '4 4'}
            />
            <text x={MARGIN.left - 10} y={y + 4} textAnchor="end" className="fill-slate-400 text-[11px]">
              {tick === 0 ? '0' : formatEurCompact(value)}
            </text>
          </g>
        );
      })}

      {data.map((item, index) => {
        const barHeight = (item.totalValueEur / axisMax) * innerHeight;
        const x = MARGIN.left + slot * index + (slot - barWidth) / 2;
        const y = baseline - barHeight;
        const isLast = index === data.length - 1;
        const isHovered = hovered === index;
        const showYear = index === 0 || item.month.endsWith('-01');
        const year = item.month.slice(0, 4);
        return (
          <g
            key={item.month}
            tabIndex={0}
            className="outline-none"
            onMouseEnter={() => setHovered(index)}
            onMouseLeave={() => setHovered((current) => (current === index ? null : current))}
            onFocus={() => setHovered(index)}
            onBlur={() => setHovered(null)}
          >
            <rect
              x={MARGIN.left + slot * index}
              y={MARGIN.top}
              width={slot}
              height={innerHeight}
              fill={isHovered ? '#eef2ff' : 'transparent'}
            />
            <rect
              x={x}
              y={MARGIN.top}
              width={barWidth}
              height={innerHeight}
              rx={6}
              className="fill-slate-100/80"
            />
            <rect
              x={x}
              y={y}
              width={barWidth}
              height={Math.max(barHeight, 0)}
              rx={Math.min(6, barWidth / 2)}
              fill={`url(#${isLast || isHovered ? `bar-active-${gradientId}` : `bar-${gradientId}`})`}
              className="chart-rise-svg transition-opacity"
              style={{
                animationDelay: `${index * 45}ms`,
                opacity: hovered == null || isHovered ? 1 : 0.5,
              }}
            />
            <text
              x={MARGIN.left + slot * index + slot / 2}
              y={baseline + 18}
              textAnchor="middle"
              className={`text-[11px] ${isLast ? 'fill-indigo-700 font-semibold' : 'fill-slate-500'}`}
            >
              {monthShortLabelFi(item.month)}
            </text>
            {showYear && (
              <text
                x={MARGIN.left + slot * index + slot / 2}
                y={baseline + 32}
                textAnchor="middle"
                className="fill-slate-400 text-[10px]"
              >
                {year}
              </text>
            )}
            <title>{`${item.labelFi}: ${formatEur(item.totalValueEur)} (${item.awardCount} voittoa)`}</title>
          </g>
        );
      })}

      {maxValue === 0 && (
        <text
          x={WIDTH / 2}
          y={MARGIN.top + innerHeight / 2}
          textAnchor="middle"
          className="fill-slate-400 text-sm"
        >
          Ei sopimusarvoja valitulla ajanjaksolla
        </text>
      )}

      {hoveredItem && (
        <g transform={`translate(${tooltipX}, ${tooltipY})`} pointerEvents="none">
          <rect width={170} height={62} rx={8} fill="#0f172a" opacity={0.94} />
          <text x={12} y={19} className="fill-white text-[11px] font-semibold">
            {hoveredItem.labelFi}
          </text>
          <text x={12} y={36} className="fill-indigo-200 text-[11px]">
            {formatEur(hoveredItem.totalValueEur)}
          </text>
          <text x={12} y={51} className="fill-slate-300 text-[10px]">
            {hoveredItem.awardCount} voittoa · {hoveredItem.companyCount} yritystä
          </text>
        </g>
      )}
      </svg>
    </div>
  );
}