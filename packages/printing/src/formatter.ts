/**
 * Receipt formatting for plain-text thermal printers (58mm / 80mm),
 * standalone printable HTML documents, and ESC/POS byte streams.
 *
 * Security (SECURITY.md §4): every dynamic field inserted into HTML passes
 * through `escapeHtml`. No runtime CDN scripts or stylesheets are emitted.
 */
import type {
  PaperWidth,
  ReceiptData,
  ReceiptLanguage,
  ReceiptLineItem,
  ReceiptPaymentLine,
  ReceiptVerificationStatus,
} from './types.js';

const DEFAULT_TIME_ZONE = 'Asia/Yangon';
const GROUP_FORMATTER = new Intl.NumberFormat('en-US', { useGrouping: true });
const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' });
const UTF8_ENCODER = new TextEncoder();

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const EN_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MY_MONTHS = [
  'ဇန်နဝါရီ',
  'ဖေဖော်ဝါရီ',
  'မတ်',
  'ဧပြီ',
  'မေ',
  'ဇွန်',
  'ဇူလိုင်',
  'ဩဂုတ်',
  'စက်တင်ဘာ',
  'အောက်တိုဘာ',
  'နိုဝင်ဘာ',
  'ဒီဇင်ဘာ',
] as const;

interface ReceiptStrings {
  readonly reprintBanner: string;
  readonly receiptNo: string;
  readonly date: string;
  readonly cashier: string;
  readonly customer: string;
  readonly discount: string;
  readonly subtotal: string;
  readonly lineDiscount: string;
  readonly orderDiscount: string;
  readonly tax: string;
  readonly taxIncluded: string;
  readonly rounding: string;
  readonly total: string;
  readonly paid: string;
  readonly creditDue: string;
  readonly tendered: string;
  readonly change: string;
  readonly reference: string;
  readonly savedLocallyOnly: string;
  readonly methods: Readonly<Record<string, string>>;
  readonly verification: Readonly<Record<ReceiptVerificationStatus, string>>;
}

const RECEIPT_STRINGS: Record<ReceiptLanguage, ReceiptStrings> = {
  en: {
    reprintBanner: 'REPRINT',
    receiptNo: 'Receipt',
    date: 'Date',
    cashier: 'Cashier',
    customer: 'Customer',
    discount: 'Discount',
    subtotal: 'Subtotal',
    lineDiscount: 'Line Discount',
    orderDiscount: 'Order Discount',
    tax: 'Tax',
    taxIncluded: 'Tax (incl.)',
    rounding: 'Rounding',
    total: 'TOTAL',
    paid: 'Paid',
    creditDue: 'Credit Due',
    tendered: 'Tendered',
    change: 'Change',
    reference: 'Ref',
    savedLocallyOnly: 'Saved on device (pending sync)',
    methods: {
      CASH: 'Cash',
      KBZPAY: 'KBZPay',
      WAVEPAY: 'WavePay',
      BANK_TRANSFER: 'Bank Transfer',
      CARD: 'Card',
      OTHER: 'Other',
    },
    verification: {
      NOT_REQUIRED: '',
      UNVERIFIED: 'UNVERIFIED',
      CASHIER_CONFIRMED: 'Cashier confirmed',
      GATEWAY_VERIFIED: 'Verified',
    },
  },
  my: {
    reprintBanner: 'ပြန်လည်ထုတ်ယူသော ပြေစာ',
    receiptNo: 'ပြေစာအမှတ်',
    date: 'ရက်စွဲ',
    cashier: 'ငွေကိုင်',
    customer: 'ဖောက်သည်',
    discount: 'လျှော့ဈေး',
    subtotal: 'ခွဲစုစုပေါင်း',
    lineDiscount: 'ပစ္စည်းလျှော့ဈေး',
    orderDiscount: 'ပြေစာလျှော့ဈေး',
    tax: 'အခွန်',
    taxIncluded: 'အခွန် (ပါဝင်ပြီး)',
    rounding: 'အကြွေညှိနှိုင်း',
    total: 'စုစုပေါင်း',
    paid: 'ပေးချေပြီး',
    creditDue: 'အကြွေးကျန်',
    tendered: 'ပေးငွေ',
    change: 'ပြန်အမ်းငွေ',
    reference: 'အကိုးအကား',
    savedLocallyOnly: 'စက်တွင်သိမ်းဆည်းပြီး (ဆင့်ခ်စောင့်ဆိုင်းနေ)',
    methods: {
      CASH: 'ငွေသား',
      KBZPAY: 'KBZPay',
      WAVEPAY: 'WavePay',
      BANK_TRANSFER: 'ဘဏ်လွှဲ',
      CARD: 'ကတ်',
      OTHER: 'အခြား',
    },
    verification: {
      NOT_REQUIRED: '',
      UNVERIFIED: 'အတည်မပြုရသေး',
      CASHIER_CONFIRMED: 'ငွေကိုင်အတည်ပြုပြီး',
      GATEWAY_VERIFIED: 'စနစ်အတည်ပြုပြီး',
    },
  },
};

/** Strictly escapes HTML special characters (`&`, `<`, `>`, `"`, `'`). */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/** Returns the fixed character width for a thermal paper roll. */
export function getPaperColumns(width: PaperWidth): number {
  return width === '58mm' ? 32 : 48;
}

/**
 * Formats an integer minor-unit amount without floating-point arithmetic.
 * Follows I18N_GUIDELINES.md §4: `12,500 Ks` (en), `12,500 ကျပ်` (my) for MMK.
 */
export function formatReceiptAmount(
  amount: number,
  currencyCode: string,
  currencyExponent: number,
  language: ReceiptLanguage = 'en',
): string {
  const safeInt = Number.isFinite(amount) ? Math.trunc(amount) : 0;
  const big = BigInt(safeInt);
  const negative = big < 0n;
  const abs = negative ? -big : big;
  const exp = Number.isFinite(currencyExponent) ? Math.max(0, Math.trunc(currencyExponent)) : 0;

  let formattedNumber: string;
  if (exp === 0) {
    formattedNumber = GROUP_FORMATTER.format(abs);
  } else {
    const scale = 10n ** BigInt(exp);
    const whole = abs / scale;
    const fraction = (abs % scale).toString().padStart(exp, '0');
    formattedNumber = `${GROUP_FORMATTER.format(whole)}.${fraction}`;
  }

  const sign = negative ? '-' : '';
  const code = currencyCode.trim().toUpperCase();
  const unit = code === 'MMK' ? (language === 'my' ? 'ကျပ်' : 'Ks') : code;
  return unit.length > 0 ? `${sign}${formattedNumber} ${unit}` : `${sign}${formattedNumber}`;
}

/** Formats thousandths (`qtyMilli`) as an exact decimal string without floats. */
export function formatQtyMilli(qtyMilli: number): string {
  const safeInt = Number.isFinite(qtyMilli) ? Math.trunc(qtyMilli) : 0;
  const negative = safeInt < 0;
  const abs = Math.abs(safeInt);
  const whole = Math.floor(abs / 1000);
  const rem = abs % 1000;
  const sign = negative ? '-' : '';
  if (rem === 0) {
    return `${sign}${GROUP_FORMATTER.format(whole)}`;
  }
  const frac = String(rem).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${GROUP_FORMATTER.format(whole)}.${frac}`;
}

function formatReceiptDateTime(
  occurredAt: string,
  businessDate: string,
  timeZone: string | undefined,
  language: ReceiptLanguage,
): string {
  const date = new Date(occurredAt);
  if (Number.isNaN(date.getTime())) {
    return businessDate || occurredAt;
  }

  const tz = timeZone && timeZone.trim().length > 0 ? timeZone : DEFAULT_TIME_ZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const byType = new Map<string, string>();
    for (const part of parts) {
      byType.set(part.type, part.value);
    }

    const day = byType.get('day') ?? '';
    const monthIndex = Number(byType.get('month') ?? '0') - 1;
    const year = byType.get('year') ?? '';
    const rawHour = byType.get('hour') ?? '00';
    const hour = rawHour === '24' ? '00' : rawHour;
    const minute = byType.get('minute') ?? '00';
    const months = language === 'my' ? MY_MONTHS : EN_MONTHS;
    const monthName = months[monthIndex] ?? '';

    if (day && monthName && year) {
      return `${day} ${monthName} ${year} ${hour}:${minute}`;
    }
  } catch {
    // Fall back to ISO / businessDate if an invalid timeZone was provided.
  }

  return businessDate || occurredAt;
}

function resolveMethodLabel(method: string, strings: ReceiptStrings): string {
  const key = method.trim().toUpperCase();
  return strings.methods[key] ?? method;
}

function resolveItemTitle(item: ReceiptLineItem): string {
  const variant = item.variantName?.trim();
  if (variant && variant.length > 0) {
    return `${item.productName} (${variant})`;
  }
  return item.productName;
}

function graphemeUnits(text: string): string[] {
  const units: string[] = [];
  for (const segment of GRAPHEME_SEGMENTER.segment(text)) {
    units.push(segment.segment);
  }
  return units;
}

function wrapLine(text: string, maxCols: number): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return [];
  }
  if (graphemeUnits(trimmed).length <= maxCols) {
    return [trimmed];
  }

  const lines: string[] = [];
  const words = trimmed.split(/\s+/);
  let current = '';
  let currentLen = 0;

  for (const word of words) {
    const wordGraphemes = graphemeUnits(word);
    if (wordGraphemes.length > maxCols) {
      if (currentLen > 0) {
        lines.push(current);
        current = '';
        currentLen = 0;
      }
      for (let i = 0; i < wordGraphemes.length; i += maxCols) {
        lines.push(wordGraphemes.slice(i, i + maxCols).join(''));
      }
      continue;
    }

    if (currentLen === 0) {
      current = word;
      currentLen = wordGraphemes.length;
    } else if (currentLen + 1 + wordGraphemes.length <= maxCols) {
      current = `${current} ${word}`;
      currentLen += 1 + wordGraphemes.length;
    } else {
      lines.push(current);
      current = word;
      currentLen = wordGraphemes.length;
    }
  }

  if (currentLen > 0) {
    lines.push(current);
  }
  return lines;
}

function wrapMultiline(text: string, maxCols: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const wrapped = wrapLine(rawLine, maxCols);
    if (wrapped.length === 0) {
      out.push('');
    } else {
      out.push(...wrapped);
    }
  }
  return out;
}

function centerText(text: string, cols: number): string {
  const len = graphemeUnits(text).length;
  if (len >= cols) {
    return text;
  }
  const padLeft = Math.floor((cols - len) / 2);
  return `${' '.repeat(padLeft)}${text}`;
}

function formatPair(left: string, right: string, cols: number): string[] {
  const leftLen = graphemeUnits(left).length;
  const rightLen = graphemeUnits(right).length;
  if (leftLen + 1 + rightLen <= cols) {
    return [`${left}${' '.repeat(cols - leftLen - rightLen)}${right}`];
  }
  const padRight = Math.max(0, cols - rightLen);
  return [...wrapLine(left, cols), `${' '.repeat(padRight)}${right}`];
}

function formatSignedAmount(
  amount: number,
  currencyCode: string,
  currencyExponent: number,
  language: ReceiptLanguage,
  showPositiveSign = false,
): string {
  const formatted = formatReceiptAmount(amount, currencyCode, currencyExponent, language);
  if (showPositiveSign && amount > 0) {
    return `+${formatted}`;
  }
  return formatted;
}

/**
 * Renders a fixed-width plain-text thermal receipt: 32 chars for `58mm`, 48 chars for `80mm`.
 */
export function renderReceiptText(receipt: ReceiptData, width: PaperWidth): string {
  const language: ReceiptLanguage = receipt.language ?? 'en';
  const strings = RECEIPT_STRINGS[language];
  const cols = getPaperColumns(width);
  const dash = '-'.repeat(cols);
  const rule = '='.repeat(cols);
  const fmt = (amount: number): string =>
    formatReceiptAmount(amount, receipt.currencyCode, receipt.currencyExponent, language);

  const lines: string[] = [];

  if (receipt.isReprint) {
    for (const line of wrapLine(`*** ${strings.reprintBanner} ***`, cols)) {
      lines.push(centerText(line, cols));
    }
  }

  for (const line of wrapLine(receipt.shopName, cols)) {
    lines.push(centerText(line, cols));
  }
  for (const line of wrapLine(receipt.branchName, cols)) {
    lines.push(centerText(line, cols));
  }
  if (receipt.branchAddress && receipt.branchAddress.trim().length > 0) {
    for (const line of wrapMultiline(receipt.branchAddress, cols)) {
      lines.push(centerText(line, cols));
    }
  }
  if (receipt.branchPhone && receipt.branchPhone.trim().length > 0) {
    for (const line of wrapLine(receipt.branchPhone, cols)) {
      lines.push(centerText(line, cols));
    }
  }
  if (receipt.headerText && receipt.headerText.trim().length > 0) {
    for (const line of wrapMultiline(receipt.headerText, cols)) {
      lines.push(centerText(line, cols));
    }
  }

  lines.push(dash);
  lines.push(...formatPair(`${strings.receiptNo}:`, receipt.receiptNumber, cols));
  lines.push(
    ...formatPair(
      `${strings.date}:`,
      formatReceiptDateTime(receipt.occurredAt, receipt.businessDate, receipt.timeZone, language),
      cols,
    ),
  );
  lines.push(...formatPair(`${strings.cashier}:`, receipt.cashierName, cols));
  if (receipt.customerName && receipt.customerName.trim().length > 0) {
    lines.push(...formatPair(`${strings.customer}:`, receipt.customerName, cols));
  }

  lines.push(dash);

  for (const item of receipt.items) {
    lines.push(...wrapLine(resolveItemTitle(item), cols));
    const qtyExpr = `  ${formatQtyMilli(item.qtyMilli)} ${item.unitName} x ${fmt(item.unitPrice)}`;
    lines.push(...formatPair(qtyExpr, fmt(item.netTotal), cols));
    if (item.discountAmount > 0) {
      lines.push(...formatPair(`  ${strings.discount}`, fmt(-item.discountAmount), cols));
    }
  }

  lines.push(dash);
  lines.push(...formatPair(strings.subtotal, fmt(receipt.subtotal), cols));

  if (receipt.lineDiscountTotal > 0) {
    lines.push(...formatPair(strings.lineDiscount, fmt(-receipt.lineDiscountTotal), cols));
  }
  if (receipt.orderDiscountTotal > 0) {
    lines.push(...formatPair(strings.orderDiscount, fmt(-receipt.orderDiscountTotal), cols));
  }
  if (receipt.taxTotal > 0) {
    if (receipt.taxAdded > 0) {
      lines.push(...formatPair(strings.tax, fmt(receipt.taxAdded), cols));
      const includedPortion = receipt.taxTotal - receipt.taxAdded;
      if (includedPortion > 0) {
        lines.push(...formatPair(strings.taxIncluded, fmt(includedPortion), cols));
      }
    } else {
      lines.push(...formatPair(strings.taxIncluded, fmt(receipt.taxTotal), cols));
    }
  }
  if (receipt.roundingAmount !== 0) {
    lines.push(
      ...formatPair(
        strings.rounding,
        formatSignedAmount(
          receipt.roundingAmount,
          receipt.currencyCode,
          receipt.currencyExponent,
          language,
          true,
        ),
        cols,
      ),
    );
  }

  lines.push(rule);
  lines.push(...formatPair(strings.total, fmt(receipt.total), cols));
  lines.push(rule);

  for (const payment of receipt.payments) {
    lines.push(
      ...formatPair(resolveMethodLabel(payment.method, strings), fmt(payment.amount), cols),
    );
    const statusLabel = strings.verification[payment.verificationStatus];
    if (statusLabel.length > 0) {
      lines.push(...wrapLine(`  [${statusLabel}]`, cols));
    }
    if (payment.reference && payment.reference.trim().length > 0) {
      lines.push(...wrapLine(`  ${strings.reference}: ${payment.reference.trim()}`, cols));
    }
    if (payment.tendered !== undefined) {
      lines.push(...formatPair(`  ${strings.tendered}`, fmt(payment.tendered), cols));
    }
    if (payment.changeGiven !== undefined && payment.changeGiven > 0) {
      lines.push(...formatPair(`  ${strings.change}`, fmt(payment.changeGiven), cols));
    }
  }

  if (receipt.paidTotal > 0 && (receipt.payments.length > 1 || receipt.creditAmount > 0)) {
    lines.push(...formatPair(strings.paid, fmt(receipt.paidTotal), cols));
  }
  if (receipt.creditAmount > 0) {
    lines.push(...formatPair(strings.creditDue, fmt(receipt.creditAmount), cols));
  }

  if (receipt.savedLocallyOnly) {
    lines.push(dash);
    for (const line of wrapLine(strings.savedLocallyOnly, cols)) {
      lines.push(centerText(line, cols));
    }
  }

  if (receipt.footerText && receipt.footerText.trim().length > 0) {
    lines.push(dash);
    for (const line of wrapMultiline(receipt.footerText, cols)) {
      lines.push(centerText(line, cols));
    }
  }

  return lines.join('\n');
}

function escapeMultilineHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br />');
}

function renderPaymentHtml(
  payment: ReceiptPaymentLine,
  strings: ReceiptStrings,
  fmt: (amount: number) => string,
): string {
  const methodLabel = escapeHtml(resolveMethodLabel(payment.method, strings));
  const statusLabel = strings.verification[payment.verificationStatus];
  const parts: string[] = [];

  parts.push(
    `<div class="row"><span>${methodLabel}</span><span class="amount">${escapeHtml(fmt(payment.amount))}</span></div>`,
  );

  if (statusLabel.length > 0) {
    const badgeClass =
      payment.verificationStatus === 'UNVERIFIED'
        ? 'badge badge-unverified'
        : 'badge badge-verified';
    parts.push(
      `<div class="sub-line"><span class="${badgeClass}">${escapeHtml(statusLabel)}</span></div>`,
    );
  }

  if (payment.reference && payment.reference.trim().length > 0) {
    parts.push(
      `<div class="sub-line">${escapeHtml(strings.reference)}: ${escapeHtml(payment.reference.trim())}</div>`,
    );
  }

  if (payment.tendered !== undefined) {
    parts.push(
      `<div class="row sub-row"><span>${escapeHtml(strings.tendered)}</span><span class="amount">${escapeHtml(fmt(payment.tendered))}</span></div>`,
    );
  }

  if (payment.changeGiven !== undefined && payment.changeGiven > 0) {
    parts.push(
      `<div class="row sub-row"><span>${escapeHtml(strings.change)}</span><span class="amount">${escapeHtml(fmt(payment.changeGiven))}</span></div>`,
    );
  }

  return `<div class="payment">${parts.join('')}</div>`;
}

/**
 * Renders a complete standalone printable HTML receipt for `58mm` or `80mm` rolls.
 * Every user-supplied field is strictly HTML-escaped.
 */
export function renderReceiptHtml(receipt: ReceiptData, width: PaperWidth): string {
  const language: ReceiptLanguage = receipt.language ?? 'en';
  const strings = RECEIPT_STRINGS[language];
  const padMm = width === '58mm' ? '3mm' : '4mm';
  const baseFontSize = width === '58mm' ? '11px' : '12px';
  const fmt = (amount: number): string =>
    formatReceiptAmount(amount, receipt.currencyCode, receipt.currencyExponent, language);

  const formattedDate = formatReceiptDateTime(
    receipt.occurredAt,
    receipt.businessDate,
    receipt.timeZone,
    language,
  );

  const itemsHtml = receipt.items
    .map((item) => {
      const title = escapeHtml(resolveItemTitle(item));
      const qtyExpr = `${formatQtyMilli(item.qtyMilli)} ${item.unitName} × ${fmt(item.unitPrice)}`;
      const discountRow =
        item.discountAmount > 0
          ? `<div class="row sub-row"><span>${escapeHtml(strings.discount)}</span><span class="amount">${escapeHtml(fmt(-item.discountAmount))}</span></div>`
          : '';
      return [
        '<div class="item">',
        `<div class="item-name">${title}</div>`,
        `<div class="row sub-row"><span>${escapeHtml(qtyExpr)}</span><span class="amount">${escapeHtml(fmt(item.netTotal))}</span></div>`,
        discountRow,
        '</div>',
      ].join('');
    })
    .join('');

  const totalsRows: string[] = [
    `<div class="row"><span>${escapeHtml(strings.subtotal)}</span><span class="amount">${escapeHtml(fmt(receipt.subtotal))}</span></div>`,
  ];

  if (receipt.lineDiscountTotal > 0) {
    totalsRows.push(
      `<div class="row"><span>${escapeHtml(strings.lineDiscount)}</span><span class="amount">${escapeHtml(fmt(-receipt.lineDiscountTotal))}</span></div>`,
    );
  }
  if (receipt.orderDiscountTotal > 0) {
    totalsRows.push(
      `<div class="row"><span>${escapeHtml(strings.orderDiscount)}</span><span class="amount">${escapeHtml(fmt(-receipt.orderDiscountTotal))}</span></div>`,
    );
  }
  if (receipt.taxTotal > 0) {
    if (receipt.taxAdded > 0) {
      totalsRows.push(
        `<div class="row"><span>${escapeHtml(strings.tax)}</span><span class="amount">${escapeHtml(fmt(receipt.taxAdded))}</span></div>`,
      );
      const includedPortion = receipt.taxTotal - receipt.taxAdded;
      if (includedPortion > 0) {
        totalsRows.push(
          `<div class="row"><span>${escapeHtml(strings.taxIncluded)}</span><span class="amount">${escapeHtml(fmt(includedPortion))}</span></div>`,
        );
      }
    } else {
      totalsRows.push(
        `<div class="row"><span>${escapeHtml(strings.taxIncluded)}</span><span class="amount">${escapeHtml(fmt(receipt.taxTotal))}</span></div>`,
      );
    }
  }
  if (receipt.roundingAmount !== 0) {
    totalsRows.push(
      `<div class="row"><span>${escapeHtml(strings.rounding)}</span><span class="amount">${escapeHtml(
        formatSignedAmount(
          receipt.roundingAmount,
          receipt.currencyCode,
          receipt.currencyExponent,
          language,
          true,
        ),
      )}</span></div>`,
    );
  }

  const paymentsHtml = receipt.payments.map((p) => renderPaymentHtml(p, strings, fmt)).join('');

  const paidSummaryHtml =
    receipt.paidTotal > 0 && (receipt.payments.length > 1 || receipt.creditAmount > 0)
      ? `<div class="row"><span>${escapeHtml(strings.paid)}</span><span class="amount">${escapeHtml(fmt(receipt.paidTotal))}</span></div>`
      : '';

  const creditHtml =
    receipt.creditAmount > 0
      ? `<div class="row strong"><span>${escapeHtml(strings.creditDue)}</span><span class="amount">${escapeHtml(fmt(receipt.creditAmount))}</span></div>`
      : '';

  const reprintBannerHtml = receipt.isReprint
    ? `<div class="reprint-banner">${escapeHtml(strings.reprintBanner)}</div>`
    : '';

  const addressHtml =
    receipt.branchAddress && receipt.branchAddress.trim().length > 0
      ? `<div class="center small">${escapeMultilineHtml(receipt.branchAddress)}</div>`
      : '';

  const phoneHtml =
    receipt.branchPhone && receipt.branchPhone.trim().length > 0
      ? `<div class="center small">${escapeHtml(receipt.branchPhone)}</div>`
      : '';

  const headerTextHtml =
    receipt.headerText && receipt.headerText.trim().length > 0
      ? `<div class="center note">${escapeMultilineHtml(receipt.headerText)}</div>`
      : '';

  const customerRowHtml =
    receipt.customerName && receipt.customerName.trim().length > 0
      ? `<div class="row"><span>${escapeHtml(strings.customer)}</span><span>${escapeHtml(receipt.customerName)}</span></div>`
      : '';

  const offlineHtml = receipt.savedLocallyOnly
    ? `<hr class="divider" /><div class="center offline-notice">${escapeHtml(strings.savedLocallyOnly)}</div>`
    : '';

  const footerHtml =
    receipt.footerText && receipt.footerText.trim().length > 0
      ? `<hr class="divider" /><div class="center footer">${escapeMultilineHtml(receipt.footerText)}</div>`
      : '';

  return [
    '<!DOCTYPE html>',
    `<html lang="${language}">`,
    '<head>',
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(receipt.receiptNumber)}</title>`,
    '<style>',
    `@page { size: ${width} auto; margin: 0; }`,
    '* { box-sizing: border-box; }',
    `html, body { margin: 0; padding: 0; background: white; color: black; width: ${width}; font-family: 'Noto Sans Myanmar', 'Noto Sans', system-ui, -apple-system, sans-serif; font-size: ${baseFontSize}; line-height: 1.4; }`,
    ':lang(my) { line-height: 1.75; }',
    `.receipt { width: ${width}; padding: ${padMm}; }`,
    '.center { text-align: center; }',
    '.shop-name { font-size: 1.25em; font-weight: 700; }',
    '.branch-name { font-weight: 600; }',
    '.small { font-size: 0.9em; }',
    '.note, .footer { margin-top: 4px; font-size: 0.9em; }',
    '.reprint-banner { text-align: center; font-weight: 700; border: 1px solid currentColor; padding: 2px 4px; margin-bottom: 6px; letter-spacing: 0.06em; }',
    '.divider { border: 0; border-top: 1px dashed currentColor; margin: 6px 0; }',
    '.divider-strong { border: 0; border-top: 2px solid currentColor; margin: 6px 0; }',
    '.row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }',
    '.sub-row { padding-left: 8px; font-size: 0.92em; }',
    '.sub-line { padding-left: 8px; font-size: 0.88em; }',
    '.amount { font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }',
    '.item { margin-bottom: 4px; }',
    '.item-name { font-weight: 500; word-break: break-word; }',
    '.grand-total { font-size: 1.15em; font-weight: 700; }',
    '.strong { font-weight: 700; }',
    '.payment { margin-bottom: 4px; }',
    '.badge { display: inline-block; font-size: 0.85em; padding: 0 4px; border: 1px solid currentColor; }',
    '.badge-unverified { font-weight: 700; border-style: dashed; }',
    '.badge-verified { font-weight: 500; }',
    '.offline-notice { font-size: 0.88em; font-style: italic; }',
    '@media print { html, body { width: auto; } }',
    '</style>',
    '</head>',
    '<body>',
    '<div class="receipt">',
    reprintBannerHtml,
    `<div class="center shop-name">${escapeHtml(receipt.shopName)}</div>`,
    `<div class="center branch-name">${escapeHtml(receipt.branchName)}</div>`,
    addressHtml,
    phoneHtml,
    headerTextHtml,
    '<hr class="divider" />',
    `<div class="row"><span>${escapeHtml(strings.receiptNo)}</span><span class="amount">${escapeHtml(receipt.receiptNumber)}</span></div>`,
    `<div class="row"><span>${escapeHtml(strings.date)}</span><span class="amount">${escapeHtml(formattedDate)}</span></div>`,
    `<div class="row"><span>${escapeHtml(strings.cashier)}</span><span>${escapeHtml(receipt.cashierName)}</span></div>`,
    customerRowHtml,
    '<hr class="divider" />',
    itemsHtml,
    '<hr class="divider" />',
    totalsRows.join(''),
    '<hr class="divider-strong" />',
    `<div class="row grand-total"><span>${escapeHtml(strings.total)}</span><span class="amount">${escapeHtml(fmt(receipt.total))}</span></div>`,
    '<hr class="divider-strong" />',
    paymentsHtml,
    paidSummaryHtml,
    creditHtml,
    offlineHtml,
    footerHtml,
    '</div>',
    '</body>',
    '</html>',
  ].join('');
}

// Standard ESC/POS command sequences
const ESC_INIT = new Uint8Array([0x1b, 0x40]);
const ESC_ALIGN_LEFT = new Uint8Array([0x1b, 0x61, 0x00]);
const ESC_ALIGN_CENTER = new Uint8Array([0x1b, 0x61, 0x01]);
const ESC_BOLD_ON = new Uint8Array([0x1b, 0x45, 0x01]);
const ESC_BOLD_OFF = new Uint8Array([0x1b, 0x45, 0x00]);
const ESC_FEED_3 = new Uint8Array([0x1b, 0x64, 0x03]);
const GS_PARTIAL_CUT = new Uint8Array([0x1d, 0x56, 0x42, 0x00]);
const LF = new Uint8Array([0x0a]);

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/**
 * Generates an ESC/POS byte stream (init `0x1B 0x40`, alignment, bold,
 * UTF-8 text lines, feed, and partial cut `0x1D 0x56 0x42 0x00`).
 */
export function buildEscPosBytes(receipt: ReceiptData, width: PaperWidth): Uint8Array {
  const language: ReceiptLanguage = receipt.language ?? 'en';
  const strings = RECEIPT_STRINGS[language];
  const cols = getPaperColumns(width);
  const dash = '-'.repeat(cols);
  const rule = '='.repeat(cols);
  const fmt = (amount: number): string =>
    formatReceiptAmount(amount, receipt.currencyCode, receipt.currencyExponent, language);

  const chunks: Uint8Array[] = [ESC_INIT];

  const pushLine = (text: string): void => {
    chunks.push(UTF8_ENCODER.encode(text), LF);
  };
  const pushLines = (lines: readonly string[]): void => {
    for (const line of lines) {
      pushLine(line);
    }
  };

  // Centered header block
  chunks.push(ESC_ALIGN_CENTER);

  if (receipt.isReprint) {
    chunks.push(ESC_BOLD_ON);
    pushLines(wrapLine(`*** ${strings.reprintBanner} ***`, cols));
    chunks.push(ESC_BOLD_OFF);
  }

  chunks.push(ESC_BOLD_ON);
  pushLines(wrapLine(receipt.shopName, cols));
  chunks.push(ESC_BOLD_OFF);

  pushLines(wrapLine(receipt.branchName, cols));

  if (receipt.branchAddress && receipt.branchAddress.trim().length > 0) {
    pushLines(wrapMultiline(receipt.branchAddress, cols));
  }
  if (receipt.branchPhone && receipt.branchPhone.trim().length > 0) {
    pushLines(wrapLine(receipt.branchPhone, cols));
  }
  if (receipt.headerText && receipt.headerText.trim().length > 0) {
    pushLines(wrapMultiline(receipt.headerText, cols));
  }

  // Left-aligned body
  chunks.push(ESC_ALIGN_LEFT);
  pushLine(dash);
  pushLines(formatPair(`${strings.receiptNo}:`, receipt.receiptNumber, cols));
  pushLines(
    formatPair(
      `${strings.date}:`,
      formatReceiptDateTime(receipt.occurredAt, receipt.businessDate, receipt.timeZone, language),
      cols,
    ),
  );
  pushLines(formatPair(`${strings.cashier}:`, receipt.cashierName, cols));
  if (receipt.customerName && receipt.customerName.trim().length > 0) {
    pushLines(formatPair(`${strings.customer}:`, receipt.customerName, cols));
  }

  pushLine(dash);

  for (const item of receipt.items) {
    pushLines(wrapLine(resolveItemTitle(item), cols));
    const qtyExpr = `  ${formatQtyMilli(item.qtyMilli)} ${item.unitName} x ${fmt(item.unitPrice)}`;
    pushLines(formatPair(qtyExpr, fmt(item.netTotal), cols));
    if (item.discountAmount > 0) {
      pushLines(formatPair(`  ${strings.discount}`, fmt(-item.discountAmount), cols));
    }
  }

  pushLine(dash);
  pushLines(formatPair(strings.subtotal, fmt(receipt.subtotal), cols));

  if (receipt.lineDiscountTotal > 0) {
    pushLines(formatPair(strings.lineDiscount, fmt(-receipt.lineDiscountTotal), cols));
  }
  if (receipt.orderDiscountTotal > 0) {
    pushLines(formatPair(strings.orderDiscount, fmt(-receipt.orderDiscountTotal), cols));
  }
  if (receipt.taxTotal > 0) {
    if (receipt.taxAdded > 0) {
      pushLines(formatPair(strings.tax, fmt(receipt.taxAdded), cols));
      const includedPortion = receipt.taxTotal - receipt.taxAdded;
      if (includedPortion > 0) {
        pushLines(formatPair(strings.taxIncluded, fmt(includedPortion), cols));
      }
    } else {
      pushLines(formatPair(strings.taxIncluded, fmt(receipt.taxTotal), cols));
    }
  }
  if (receipt.roundingAmount !== 0) {
    pushLines(
      formatPair(
        strings.rounding,
        formatSignedAmount(
          receipt.roundingAmount,
          receipt.currencyCode,
          receipt.currencyExponent,
          language,
          true,
        ),
        cols,
      ),
    );
  }

  pushLine(rule);
  chunks.push(ESC_BOLD_ON);
  pushLines(formatPair(strings.total, fmt(receipt.total), cols));
  chunks.push(ESC_BOLD_OFF);
  pushLine(rule);

  for (const payment of receipt.payments) {
    pushLines(formatPair(resolveMethodLabel(payment.method, strings), fmt(payment.amount), cols));
    const statusLabel = strings.verification[payment.verificationStatus];
    if (statusLabel.length > 0) {
      pushLines(wrapLine(`  [${statusLabel}]`, cols));
    }
    if (payment.reference && payment.reference.trim().length > 0) {
      pushLines(wrapLine(`  ${strings.reference}: ${payment.reference.trim()}`, cols));
    }
    if (payment.tendered !== undefined) {
      pushLines(formatPair(`  ${strings.tendered}`, fmt(payment.tendered), cols));
    }
    if (payment.changeGiven !== undefined && payment.changeGiven > 0) {
      pushLines(formatPair(`  ${strings.change}`, fmt(payment.changeGiven), cols));
    }
  }

  if (receipt.paidTotal > 0 && (receipt.payments.length > 1 || receipt.creditAmount > 0)) {
    pushLines(formatPair(strings.paid, fmt(receipt.paidTotal), cols));
  }
  if (receipt.creditAmount > 0) {
    chunks.push(ESC_BOLD_ON);
    pushLines(formatPair(strings.creditDue, fmt(receipt.creditAmount), cols));
    chunks.push(ESC_BOLD_OFF);
  }

  if (receipt.savedLocallyOnly) {
    pushLine(dash);
    chunks.push(ESC_ALIGN_CENTER);
    pushLines(wrapLine(strings.savedLocallyOnly, cols));
    chunks.push(ESC_ALIGN_LEFT);
  }

  if (receipt.footerText && receipt.footerText.trim().length > 0) {
    pushLine(dash);
    chunks.push(ESC_ALIGN_CENTER);
    pushLines(wrapMultiline(receipt.footerText, cols));
    chunks.push(ESC_ALIGN_LEFT);
  }

  chunks.push(ESC_FEED_3, GS_PARTIAL_CUT);
  return concatBytes(chunks);
}
