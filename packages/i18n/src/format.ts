import { RESOURCES, type Locale } from './catalog.js';

export const DEFAULT_TIME_ZONE = 'Asia/Yangon';

const EN_US_INT_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

const BURMESE_ZERO_CODE = 0x1040;
const ASCII_ZERO_CODE = 0x30;

export interface FormatMoneyOptions {
  locale?: Locale | undefined;
  currencyCode?: string | undefined;
  currencyExponent?: number | undefined;
  burmeseDigits?: boolean | undefined;
  showSymbol?: boolean | undefined;
}

export interface ParseMoneyOptions {
  currencyExponent?: number | undefined;
  allowNegative?: boolean | undefined;
}

export interface FormatDigitsOptions {
  burmeseDigits?: boolean | undefined;
}

/**
 * Converts ASCII digits (`0`-`9`) to Burmese digits (`၀`-`၉`).
 */
export function toBurmeseDigits(value: string | number): string {
  return String(value).replace(/[0-9]/g, (digit) =>
    String.fromCharCode(BURMESE_ZERO_CODE + (digit.charCodeAt(0) - ASCII_ZERO_CODE)),
  );
}

/**
 * Converts Burmese digits (`၀`-`၉`) to ASCII digits (`0`-`9`).
 */
export function fromBurmeseDigits(value: string): string {
  return value.replace(/[\u1040-\u1049]/g, (digit) =>
    String.fromCharCode(ASCII_ZERO_CODE + (digit.charCodeAt(0) - BURMESE_ZERO_CODE)),
  );
}

/**
 * Formats integer minor-unit money amounts without floating-point arithmetic.
 *
 * Examples:
 * - `formatMoney(12500)` -> `"12,500 Ks"`
 * - `formatMoney(12500, { locale: 'my' })` -> `"12,500 ကျပ်"`
 * - `formatMoney(-500)` -> `"-500 Ks"`
 * - `formatMoney(1250, { currencyCode: 'USD', currencyExponent: 2 })` -> `"12.50 USD"`
 */
export function formatMoney(amount: number, options?: FormatMoneyOptions): string {
  const locale: Locale = options?.locale ?? 'en';
  const currencyCode = (options?.currencyCode ?? 'MMK').toUpperCase();
  const exponent = options?.currencyExponent ?? (currencyCode === 'MMK' ? 0 : 2);
  const showSymbol = options?.showSymbol ?? true;
  const burmeseDigits = options?.burmeseDigits ?? false;

  const safeInt = Number.isFinite(amount) ? Math.trunc(amount) : 0;
  const isNegative = safeInt < 0;
  const abs = Math.abs(safeInt);

  let numberPart: string;
  if (exponent <= 0) {
    numberPart = EN_US_INT_FORMATTER.format(abs);
  } else {
    const divisor = 10 ** exponent;
    const major = Math.floor(abs / divisor);
    const minor = abs % divisor;
    numberPart = `${EN_US_INT_FORMATTER.format(major)}.${String(minor).padStart(exponent, '0')}`;
  }

  const signed = isNegative && abs !== 0 ? `-${numberPart}` : numberPart;
  const formattedNumber = burmeseDigits ? toBurmeseDigits(signed) : signed;

  if (!showSymbol) {
    return formattedNumber;
  }

  if (currencyCode === 'MMK') {
    const symbol = RESOURCES[locale].common.currency.mmkSymbol;
    return `${formattedNumber} ${symbol}`;
  }

  return `${formattedNumber} ${currencyCode}`;
}

/**
 * Parses user money input (accepting ASCII or Burmese digits, grouping commas,
 * and optional MMK/Ks/ကျပ် suffix) into exact integer minor units.
 * Returns `null` when invalid.
 */
export function parseMoneyInput(input: string, options?: ParseMoneyOptions): number | null {
  const exponent = options?.currencyExponent ?? 0;
  const allowNegative = options?.allowNegative ?? true;

  const cleaned = fromBurmeseDigits(input)
    .trim()
    .replace(/(?:ks|mmk|ကျပ်)\s*$/i, '')
    .replace(/[,\s]/g, '');

  if (cleaned.length === 0) {
    return null;
  }

  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    return null;
  }

  const sign = match[1];
  const intPart = match[2];
  const fracPart = match[3];

  if (intPart === undefined) {
    return null;
  }

  if (sign === '-' && !allowNegative) {
    return null;
  }

  if (exponent <= 0) {
    if (fracPart !== undefined) {
      return null;
    }
    const parsed = Number(intPart);
    if (!Number.isSafeInteger(parsed)) {
      return null;
    }
    return sign === '-' && parsed !== 0 ? -parsed : parsed;
  }

  if (fracPart !== undefined && fracPart.length > exponent) {
    return null;
  }

  const paddedFrac = (fracPart ?? '').padEnd(exponent, '0');
  const combined = Number(`${intPart}${paddedFrac}`);
  if (!Number.isSafeInteger(combined)) {
    return null;
  }
  return sign === '-' && combined !== 0 ? -combined : combined;
}

/**
 * Formats a `qtyMilli` integer (thousandths of a unit) cleanly without
 * floating-point inaccuracies.
 *
 * Examples: `1000` -> `"1"`, `1500` -> `"1.5"`, `2250` -> `"2.25"`, `1000000` -> `"1,000"`.
 */
export function formatQuantity(
  qtyMilli: number,
  _locale: Locale = 'en',
  options?: FormatDigitsOptions,
): string {
  const safeInt = Number.isFinite(qtyMilli) ? Math.trunc(qtyMilli) : 0;
  const isNegative = safeInt < 0;
  const abs = Math.abs(safeInt);
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;

  const wholeStr = EN_US_INT_FORMATTER.format(whole);
  const numberPart =
    frac === 0 ? wholeStr : `${wholeStr}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
  const signed = isNegative && abs !== 0 ? `-${numberPart}` : numberPart;

  return options?.burmeseDigits ? toBurmeseDigits(signed) : signed;
}

function getMonthLabel(locale: Locale, monthIndex: number): string {
  const key = String(monthIndex) as keyof typeof RESOURCES.en.common.months;
  if (locale === 'my') {
    return RESOURCES.my.common.months[key] ?? '';
  }
  return RESOURCES.en.common.monthsShort[key] ?? '';
}

function extractDateParts(
  isoOrDate: string | Date,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number } | null {
  if (typeof isoOrDate === 'string') {
    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoOrDate.trim());
    if (dateOnlyMatch) {
      return {
        year: Number(dateOnlyMatch[1]),
        month: Number(dateOnlyMatch[2]),
        day: Number(dateOnlyMatch[3]),
        hour: 0,
        minute: 0,
      };
    }
  }

  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value);
    else if (part.type === 'minute') minute = Number(part.value);
  }

  return { year, month, day, hour, minute };
}

/**
 * Formats an ISO timestamp, `YYYY-MM-DD` business date, or `Date` in the
 * specified branch time zone (default `Asia/Yangon`).
 *
 * Examples:
 * - `en`: `"29 Dec 2026"`
 * - `my`: `"29 ဒီဇင်ဘာ 2026"`
 */
export function formatDate(
  isoOrDate: string | Date,
  locale: Locale = 'en',
  timeZone: string = DEFAULT_TIME_ZONE,
  options?: FormatDigitsOptions,
): string {
  const parts = extractDateParts(isoOrDate, timeZone);
  if (!parts) {
    return '';
  }

  const monthLabel = getMonthLabel(locale, parts.month - 1);
  const formatted = `${parts.day} ${monthLabel} ${parts.year}`;
  return options?.burmeseDigits ? toBurmeseDigits(formatted) : formatted;
}

/**
 * Formats an ISO timestamp or `Date` with date and 24-hour time in the
 * specified branch time zone (default `Asia/Yangon`).
 *
 * Examples:
 * - `en`: `"29 Dec 2026, 14:30"`
 * - `my`: `"29 ဒီဇင်ဘာ 2026, 14:30"`
 */
export function formatDateTime(
  isoOrDate: string | Date,
  locale: Locale = 'en',
  timeZone: string = DEFAULT_TIME_ZONE,
  options?: FormatDigitsOptions,
): string {
  const parts = extractDateParts(isoOrDate, timeZone);
  if (!parts) {
    return '';
  }

  const monthLabel = getMonthLabel(locale, parts.month - 1);
  const hh = String(parts.hour).padStart(2, '0');
  const mm = String(parts.minute).padStart(2, '0');
  const formatted = `${parts.day} ${monthLabel} ${parts.year}, ${hh}:${mm}`;
  return options?.burmeseDigits ? toBurmeseDigits(formatted) : formatted;
}

/**
 * Normalizes Myanmar mobile phone numbers (`09…`, `+959…`, `959…`, `00959…`,
 * accepting both ASCII and Burmese digits) into E.164 format (`+959…`).
 * Returns `null` if the input is not a valid Myanmar mobile number.
 */
export function normalizeMyanmarPhone(input: string): string | null {
  const stripped = fromBurmeseDigits(input)
    .trim()
    .replace(/[\s\-().]/g, '');

  if (stripped.length === 0) {
    return null;
  }

  let normalized: string;
  if (stripped.startsWith('+9509')) {
    normalized = `+959${stripped.slice(5)}`;
  } else if (stripped.startsWith('+959')) {
    normalized = stripped;
  } else if (stripped.startsWith('00959')) {
    normalized = `+959${stripped.slice(5)}`;
  } else if (stripped.startsWith('959')) {
    normalized = `+${stripped}`;
  } else if (stripped.startsWith('09')) {
    normalized = `+95${stripped.slice(1)}`;
  } else {
    return null;
  }

  // Myanmar mobile subscriber numbers after +959 are 7 to 9 digits
  if (!/^\+959\d{7,9}$/.test(normalized)) {
    return null;
  }

  return normalized;
}
