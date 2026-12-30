import { clsx } from 'clsx';
import type { HTMLAttributes } from 'react';

export type MoneyTextSize = 'body' | 'title' | 'total' | 'change';

export interface MoneyTextProps extends HTMLAttributes<HTMLElement> {
  amount: number;
  currencyCode?: string | undefined;
  currencyExponent?: number | undefined;
  locale?: string | undefined;
  size?: MoneyTextSize | undefined;
  showSign?: boolean | undefined;
  burmeseDigits?: boolean | undefined;
  as?: 'span' | 'div' | 'p' | 'strong' | undefined;
}

const GROUP_FORMATTER = new Intl.NumberFormat('en-US', {
  useGrouping: true,
  maximumFractionDigits: 0,
});

const MYANMAR_DIGITS = ['၀', '၁', '၂', '၃', '၄', '၅', '၆', '၇', '၈', '၉'] as const;

function toBurmeseDigits(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      out += MYANMAR_DIGITS[code - 48] ?? text.charAt(i);
    } else {
      out += text.charAt(i);
    }
  }
  return out;
}

/**
 * Formats integer minor-unit money values without floating-point arithmetic.
 * MMK uses "Ks" in English and "ကျပ်" in Burmese (I18N_GUIDELINES.md §4).
 */
export function formatMoneyText(
  amount: number,
  options?: {
    currencyCode?: string | undefined;
    currencyExponent?: number | undefined;
    locale?: string | undefined;
    showSign?: boolean | undefined;
    burmeseDigits?: boolean | undefined;
  },
): string {
  const currencyCode = (options?.currencyCode ?? 'MMK').toUpperCase();
  const exponent = Math.max(
    0,
    Math.trunc(options?.currencyExponent ?? (currencyCode === 'MMK' ? 0 : 2)),
  );
  const locale = options?.locale ?? 'en';
  const showSign = options?.showSign ?? false;
  const burmeseDigits = options?.burmeseDigits ?? false;

  const integerAmount = Math.trunc(amount);
  const isNegative = integerAmount < 0;
  const abs = Math.abs(integerAmount);

  let numberText: string;
  if (exponent === 0) {
    numberText = GROUP_FORMATTER.format(abs);
  } else {
    const factor = 10 ** exponent;
    const whole = Math.floor(abs / factor);
    const fraction = String(abs % factor).padStart(exponent, '0');
    numberText = `${GROUP_FORMATTER.format(whole)}.${fraction}`;
  }

  if (burmeseDigits) {
    numberText = toBurmeseDigits(numberText);
  }

  const sign = isNegative ? '-' : showSign && abs > 0 ? '+' : '';
  const unit =
    currencyCode === 'MMK' ? (locale.toLowerCase().startsWith('my') ? 'ကျပ်' : 'Ks') : currencyCode;

  return `${sign}${numberText} ${unit}`;
}

export function MoneyText({
  amount,
  currencyCode = 'MMK',
  currencyExponent,
  locale = 'en',
  size = 'body',
  showSign = false,
  burmeseDigits = false,
  as = 'span',
  className,
  ...rest
}: MoneyTextProps) {
  const formatted = formatMoneyText(amount, {
    currencyCode,
    currencyExponent,
    locale,
    showSign,
    burmeseDigits,
  });

  const classes = clsx('pos-money', 'tabular-nums', `pos-text-${size}`, className);

  switch (as) {
    case 'div':
      return (
        <div className={classes} {...rest}>
          {formatted}
        </div>
      );
    case 'p':
      return (
        <p className={classes} {...rest}>
          {formatted}
        </p>
      );
    case 'strong':
      return (
        <strong className={classes} {...rest}>
          {formatted}
        </strong>
      );
    case 'span':
    default:
      return (
        <span className={classes} {...rest}>
          {formatted}
        </span>
      );
  }
}
