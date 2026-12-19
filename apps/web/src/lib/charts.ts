export interface ChartColor {
  /** Solid hex color (SVG dots, borders). */
  hex: string;
  /** Gradient start color. */
  from: string;
  /** Gradient end color. */
  to: string;
  /** Tailwind chip classes for category badges. */
  chipClass: string;
}

const PALETTE: Record<string, ChartColor> = {
  'it-services': {
    hex: '#6366f1',
    from: '#6366f1',
    to: '#a855f7',
    chipClass: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  },
  software: {
    hex: '#a855f7',
    from: '#a855f7',
    to: '#d946ef',
    chipClass: 'bg-violet-50 text-violet-700 ring-violet-200',
  },
  hardware: {
    hex: '#06b6d4',
    from: '#06b6d4',
    to: '#3b82f6',
    chipClass: 'bg-cyan-50 text-cyan-700 ring-cyan-200',
  },
  'network-equipment': {
    hex: '#10b981',
    from: '#10b981',
    to: '#14b8a6',
    chipClass: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  },
  'telecom-services': {
    hex: '#f59e0b',
    from: '#f59e0b',
    to: '#f97316',
    chipClass: 'bg-amber-50 text-amber-700 ring-amber-200',
  },
  'it-hardware-support': {
    hex: '#f43f5e',
    from: '#f43f5e',
    to: '#ec4899',
    chipClass: 'bg-rose-50 text-rose-700 ring-rose-200',
  },
  other: {
    hex: '#64748b',
    from: '#64748b',
    to: '#94a3b8',
    chipClass: 'bg-slate-100 text-slate-700 ring-slate-200',
  },
};

export const FALLBACK_CHART_COLOR: ChartColor = PALETTE.other;

export function categoryColor(id: string | undefined | null): ChartColor {
  return (id && PALETTE[id]) || FALLBACK_CHART_COLOR;
}

/** Gradient pairs used for ranked horizontal bars (rank 1..6). */
export const RANK_GRADIENTS: { from: string; to: string }[] = [
  { from: '#6366f1', to: '#8b5cf6' },
  { from: '#8b5cf6', to: '#d946ef' },
  { from: '#06b6d4', to: '#3b82f6' },
  { from: '#10b981', to: '#22d3ee' },
  { from: '#f59e0b', to: '#fb923c' },
  { from: '#f43f5e', to: '#fb7185' },
];