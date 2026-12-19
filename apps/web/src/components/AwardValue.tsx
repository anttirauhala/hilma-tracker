import type { AwardRecord } from '@hilma/core/types';
import { formatEur } from '../lib/format';

interface AwardValueProps {
  award: AwardRecord;
  variant?: 'row' | 'card';
}

/**
 * Shows the awarded contract value (BT-720) when available. For framework
 * arrangements the published framework maximum (BT-271) is shown separately so
 * it is never confused with the awarded contract value.
 */
export function AwardValue({ award, variant = 'row' }: AwardValueProps) {
  const amountClass =
    variant === 'card'
      ? 'text-base font-bold tracking-tight text-slate-900'
      : 'font-semibold text-slate-900';
  const currencyClass =
    variant === 'card' ? 'text-[11px] text-slate-500' : 'text-xs text-slate-500';

  const noticeFrameworkValue = award.noticeFrameworkValue;
  const lotFrameworkValue = award.frameworkValue;
  const primaryFrameworkValue = noticeFrameworkValue ?? lotFrameworkValue;
  const lotDiffers =
    !!noticeFrameworkValue &&
    !!lotFrameworkValue &&
    (noticeFrameworkValue.amount !== lotFrameworkValue.amount ||
      noticeFrameworkValue.currency !== lotFrameworkValue.currency);

  const contractValue = award.value && award.value.amount > 0 ? award.value : undefined;

  if (contractValue) {
    return (
      <>
        <p className={amountClass}>{formatEur(contractValue.amount)}</p>
        <p className={currencyClass}>{contractValue.currency}</p>
        {primaryFrameworkValue && (
          <p className="mt-1 text-[11px] leading-snug text-slate-500">
            Puitejärjestelyn enimmäisarvo {formatEur(primaryFrameworkValue.amount)}
            {lotDiffers && lotFrameworkValue
              ? ` (osa-alue ${formatEur(lotFrameworkValue.amount)})`
              : ''}
          </p>
        )}
      </>
    );
  }

  if (primaryFrameworkValue) {
    return (
      <>
        <p className="text-[11px] font-medium text-amber-700">Puitejärjestelyn enimmäisarvo</p>
        <p className={amountClass}>{formatEur(primaryFrameworkValue.amount)}</p>
        <p className={currencyClass}>
          {primaryFrameworkValue.currency}
          {lotDiffers && lotFrameworkValue
            ? ` · osa-alue ${formatEur(lotFrameworkValue.amount)}`
            : ''}
        </p>
      </>
    );
  }

  return <p className={amountClass}>Arvo ei tiedossa</p>;
}