import { IT_CATEGORIES, itCategoryById } from '@hilma/core/config';

export { IT_CATEGORIES };

export function formatEur(amount: number | undefined | null): string {
  if (amount == null) return '–';
  return new Intl.NumberFormat('fi-FI', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDate(isoDate: string | undefined | null): string {
  if (!isoDate) return '–';
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat('fi-FI', { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

export function formatDateTime(isoDateTime: string | undefined | null): string {
  if (!isoDateTime) return '–';
  const date = new Date(isoDateTime);
  if (Number.isNaN(date.getTime())) return isoDateTime;
  return new Intl.DateTimeFormat('fi-FI', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function categoryLabel(id: string | undefined | null): string | undefined {
  return itCategoryById(id ?? undefined)?.labelFi;
}

const MONTHS_SHORT_FI = [
  'tammi',
  'helmi',
  'maalis',
  'huhti',
  'touko',
  'kesä',
  'heinä',
  'elo',
  'syys',
  'loka',
  'marras',
  'joulu',
];

export function monthShortLabelFi(month: string): string {
  const monthIndex = Number.parseInt(month.slice(5, 7), 10) - 1;
  return MONTHS_SHORT_FI[monthIndex] ?? month;
}

export function formatNumber(value: number | undefined | null): string {
  if (value == null) return '–';
  return new Intl.NumberFormat('fi-FI').format(value);
}

export function formatEurCompact(amount: number | undefined | null): string {
  if (amount == null) return '–';
  const abs = Math.abs(amount);
  const format = (value: number, maxFractionDigits: number) =>
    new Intl.NumberFormat('fi-FI', { maximumFractionDigits: maxFractionDigits }).format(value);
  if (abs >= 1_000_000_000) return `${format(amount / 1_000_000_000, 1)} Mrd €`;
  if (abs >= 1_000_000) return `${format(amount / 1_000_000, 1)} M€`;
  if (abs >= 1_000) return `${format(amount / 1_000, abs >= 100_000 ? 0 : 1)} t€`;
  return formatEur(amount);
}
