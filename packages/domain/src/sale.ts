/**
 * Sale pricing, discount allocation, payments, cash rounding and return refunds.
 * Implements OFFLINE_ARCHITECTURE §3.1 and the conventions in ADR-52.
 *
 * All amounts are integer minor units; quantities are thousandths (qtyMilli).
 */
import {
  allocateLargestRemainder,
  assertNonNegativeInteger,
  assertPositiveInteger,
  assertSafeInteger,
  cashRoundingAmount,
  mulDivHalfUp,
  sumSafe,
} from './money.js';
import { QTY_SCALE } from './quantity.js';
import { calculateTax } from './tax.js';

export type DiscountKind = 'AMOUNT' | 'PERCENT';

export interface DiscountInput {
  readonly kind: DiscountKind;
  /**
   * AMOUNT: minor units (must not exceed the amount it applies to).
   * PERCENT: basis points, 0..10000 (500 = 5%).
   */
  readonly value: number;
}

const PERCENT_SCALE = 10_000;

/**
 * Resolves a discount to an integer amount.
 * AMOUNT is taken as given (bounded by `gross`); PERCENT is
 * roundHalfUp(gross × value / 10000), where value is in basis points.
 */
export function resolveDiscountAmount(
  gross: number,
  discount: DiscountInput | null | undefined,
): number {
  assertNonNegativeInteger(gross, 'gross');
  if (discount === null || discount === undefined) {
    return 0;
  }
  assertSafeInteger(discount.value, 'discount.value');

  if (discount.kind === 'AMOUNT') {
    if (discount.value < 0) {
      throw new RangeError('Amount discount must be >= 0');
    }
    if (discount.value > gross) {
      throw new RangeError('Discount cannot exceed the amount it applies to');
    }
    return discount.value;
  }

  if (discount.kind === 'PERCENT') {
    if (discount.value < 0 || discount.value > PERCENT_SCALE) {
      throw new RangeError('Percent discount value must be basis points in 0..10000');
    }
    return mulDivHalfUp(gross, discount.value, PERCENT_SCALE, 'percent discount');
  }

  throw new RangeError(`Unknown discount kind: ${String((discount as { kind?: unknown }).kind)}`);
}

/** lineGross = roundHalfUp(unitPrice × qtyMilli / 1000). */
export function lineGrossAmount(unitPrice: number, qtyMilli: number): number {
  assertNonNegativeInteger(unitPrice, 'unitPrice');
  assertPositiveInteger(qtyMilli, 'qtyMilli');
  return mulDivHalfUp(unitPrice, qtyMilli, QTY_SCALE, 'line gross');
}

export interface SaleLineInput {
  readonly unitPrice: number;
  readonly qtyMilli: number;
  readonly lineDiscount?: DiscountInput | null | undefined;
  readonly taxRateBp?: number | undefined;
  readonly taxInclusive?: boolean | undefined;
}

export interface CalculatedSaleLine {
  /** roundHalfUp(unitPrice × qtyMilli / 1000) */
  readonly grossAmount: number;
  /** Line discount only; order discount is separate. */
  readonly discountAmount: number;
  /** grossAmount − discountAmount */
  readonly lineAfterDiscount: number;
  /** Proportional share of the order discount (largest remainder). */
  readonly orderDiscountShare: number;
  /** lineAfterDiscount − orderDiscountShare */
  readonly taxableBase: number;
  readonly taxAmount: number;
  /** Inclusive: taxableBase. Exclusive: taxableBase + taxAmount. */
  readonly netTotal: number;
}

export interface CalculatedSale {
  readonly lines: readonly CalculatedSaleLine[];
  /** Sum of line gross amounts. */
  readonly subtotal: number;
  readonly lineDiscountTotal: number;
  readonly orderDiscountTotal: number;
  /** All tax, inclusive and exclusive. */
  readonly taxTotal: number;
  /** Exclusive tax only; added to the total. */
  readonly taxAdded: number;
  /** subtotal − lineDiscountTotal − orderDiscountTotal + taxAdded, before cash rounding. */
  readonly totalBeforeRounding: number;
}

/**
 * Calculates a sale's lines and totals before cash rounding.
 *
 * 1. lineGross = roundHalfUp(unitPrice × qtyMilli / 1000)
 * 2. Line discount, then lineAfter = lineGross − discount
 * 3. Order discount is split across lines in proportion to lineAfter with the
 *    largest remainder method, so the shares add up exactly
 * 4. Tax per line on taxableBase = lineAfter − orderDiscountShare
 * 5. totalBeforeRounding = subtotal − discounts + exclusive tax
 */
export function calculateSale(
  lines: readonly SaleLineInput[],
  orderDiscount?: DiscountInput | null,
): CalculatedSale {
  if (lines.length === 0) {
    throw new RangeError('A sale needs at least one line');
  }

  const beforeOrderDiscount = lines.map((line, index) => {
    assertNonNegativeInteger(line.unitPrice, `lines[${index}].unitPrice`);
    assertPositiveInteger(line.qtyMilli, `lines[${index}].qtyMilli`);
    const grossAmount = mulDivHalfUp(line.unitPrice, line.qtyMilli, QTY_SCALE, 'line gross');
    const discountAmount = resolveDiscountAmount(grossAmount, line.lineDiscount);
    return {
      grossAmount,
      discountAmount,
      lineAfterDiscount: grossAmount - discountAmount,
      taxRateBp: line.taxRateBp ?? 0,
      taxInclusive: line.taxInclusive ?? false,
    };
  });

  const predeterminedSubtotal = sumSafe(
    beforeOrderDiscount.map((line) => line.grossAmount),
    'subtotal',
  );
  const lineDiscountTotal = sumSafe(
    beforeOrderDiscount.map((line) => line.discountAmount),
    'line discount total',
  );
  const sumAfterLineDiscounts = sumSafe(
    beforeOrderDiscount.map((line) => line.lineAfterDiscount),
    'discounted lines',
  );

  // An order PERCENT discount is applied to the sum after line discounts.
  const orderDiscountTotal = resolveDiscountAmount(sumAfterLineDiscounts, orderDiscount);
  const orderShares = allocateLargestRemainder(
    orderDiscountTotal,
    beforeOrderDiscount.map((line) => line.lineAfterDiscount),
  );

  const calculatedLines: CalculatedSaleLine[] = beforeOrderDiscount.map((line, index) => {
    const orderDiscountShare = orderShares[index] ?? 0;
    const taxableBase = line.lineAfterDiscount - orderDiscountShare;
    if (taxableBase < 0) {
      throw new RangeError('Order discount share exceeds the discounted line amount');
    }
    const taxAmount = calculateTax(taxableBase, line.taxRateBp, line.taxInclusive);
    const netTotal = line.taxInclusive ? taxableBase : taxableBase + taxAmount;
    return {
      grossAmount: line.grossAmount,
      discountAmount: line.discountAmount,
      lineAfterDiscount: line.lineAfterDiscount,
      orderDiscountShare,
      taxableBase,
      taxAmount,
      netTotal,
    };
  });

  const taxTotal = sumSafe(
    calculatedLines.map((line) => line.taxAmount),
    'tax total',
  );
  const taxAdded = sumSafe(
    calculatedLines
      .filter((_, index) => beforeOrderDiscount[index]?.taxInclusive === false)
      .map((line) => line.taxAmount),
    'tax added',
  );

  const totalBeforeRounding =
    predeterminedSubtotal - lineDiscountTotal - orderDiscountTotal + taxAdded;

  const sumOfNetTotals = sumSafe(
    calculatedLines.map((line) => line.netTotal),
    'sum of line net totals',
  );
  if (sumOfNetTotals !== totalBeforeRounding) {
    throw new Error('Internal inconsistency: line net totals do not add up to the sale total');
  }

  return {
    lines: calculatedLines,
    subtotal: predeterminedSubtotal,
    lineDiscountTotal,
    orderDiscountTotal,
    taxTotal,
    taxAdded,
    totalBeforeRounding,
  };
}

export interface SalePaymentInput {
  readonly totalBeforeRounding: number;
  readonly nonCashTotal: number;
  readonly creditAmount: number;
  /** Cash handed over. Defaults to the exact cash amount due (no change). */
  readonly cashTendered?: number | null | undefined;
  /** Cash rounding unit from sales.cashRoundingUnit. 0 or absent = no rounding. */
  readonly cashRoundingUnit?: number | null | undefined;
}

export interface SalePaymentSummary {
  /** totalBeforeRounding + roundingAmount */
  readonly total: number;
  /** totalBeforeRounding − nonCashTotal − creditAmount */
  readonly cashDue: number;
  /** Rounded cash amount − cashDue, may be negative. */
  readonly roundingAmount: number;
  /** Cash the customer pays: cashDue + roundingAmount. */
  readonly cashAmount: number;
  /** cashAmount + nonCashTotal. paidTotal + creditAmount = total. */
  readonly paidTotal: number;
  readonly creditAmount: number;
  /** cashTendered − cashAmount. */
  readonly changeGiven: number;
}

/**
 * Cash rounding applies only to the cash portion, after non-cash payments and
 * credit are subtracted. Change is cashTendered − cashAmount.
 */
export function calculateSalePayments(input: SalePaymentInput): SalePaymentSummary {
  assertNonNegativeInteger(input.totalBeforeRounding, 'totalBeforeRounding');
  assertNonNegativeInteger(input.nonCashTotal, 'nonCashTotal');
  assertNonNegativeInteger(input.creditAmount, 'creditAmount');

  if (input.nonCashTotal + input.creditAmount > input.totalBeforeRounding) {
    throw new RangeError('Payments and credit cannot exceed the sale total');
  }

  const cashDue = input.totalBeforeRounding - input.nonCashTotal - input.creditAmount;
  const roundingUnit = input.cashRoundingUnit ?? 0;
  const roundingAmount = cashRoundingAmount(cashDue, roundingUnit);
  const cashAmount = cashDue + roundingAmount;
  const total = input.totalBeforeRounding + roundingAmount;

  const cashTendered = input.cashTendered ?? cashAmount;
  assertNonNegativeInteger(cashTendered, 'cashTendered');
  if (cashTendered < cashAmount) {
    throw new RangeError('cashTendered cannot be less than the cash amount due');
  }
  const changeGiven = cashTendered - cashAmount;
  const paidTotal = sumSafe([input.nonCashTotal, cashAmount], 'paid total');

  if (sumSafe([paidTotal, input.creditAmount], 'payments plus credit') !== total) {
    throw new Error('Internal inconsistency: paidTotal + creditAmount must equal total');
  }

  return {
    total,
    cashDue,
    roundingAmount,
    cashAmount,
    paidTotal,
    creditAmount: input.creditAmount,
    changeGiven,
  };
}

/**
 * Refund due for a line after a cumulative returned quantity, pro rata to quantity
 * with half-up rounding. Returning the whole quantity returns the exact netTotal.
 */
export function cumulativeReturnRefund(
  netTotal: number,
  lineQtyMilli: number,
  cumulativeReturnedQtyMilli: number,
): number {
  assertNonNegativeInteger(netTotal, 'netTotal');
  assertPositiveInteger(lineQtyMilli, 'lineQtyMilli');
  assertNonNegativeInteger(cumulativeReturnedQtyMilli, 'cumulativeReturnedQtyMilli');
  if (cumulativeReturnedQtyMilli > lineQtyMilli) {
    throw new RangeError('Returned quantity cannot exceed the sold quantity');
  }
  if (cumulativeReturnedQtyMilli === 0) {
    return 0;
  }
  if (cumulativeReturnedQtyMilli === lineQtyMilli) {
    return netTotal;
  }
  return mulDivHalfUp(netTotal, cumulativeReturnedQtyMilli, lineQtyMilli, 'return refund');
}

/**
 * Refund for one more return against a line. Computed from the cumulative target
 * so repeated partial returns always sum to the line's netTotal (ADR-52).
 */
export function returnRefund(
  netTotal: number,
  lineQtyMilli: number,
  alreadyReturnedQtyMilli: number,
  returningQtyMilli: number,
): number {
  assertNonNegativeInteger(alreadyReturnedQtyMilli, 'alreadyReturnedQtyMilli');
  assertPositiveInteger(returningQtyMilli, 'returningQtyMilli');
  const cumulative = sumSafe(
    [alreadyReturnedQtyMilli, returningQtyMilli],
    'cumulative returned quantity',
  );
  if (cumulative > lineQtyMilli) {
    throw new RangeError('Return quantity cannot exceed the sold quantity');
  }
  return (
    cumulativeReturnRefund(netTotal, lineQtyMilli, cumulative) -
    cumulativeReturnRefund(netTotal, lineQtyMilli, alreadyReturnedQtyMilli)
  );
}

/**
 * The sale's cash rounding amount is refunded with the final return of the sale
 * (OFFLINE_ARCHITECTURE §3.1 rule 7). `isFinalReturn` is true when nothing of the
 * sale remains unreturned.
 */
export function finalReturnRoundingRefund(
  saleRoundingAmount: number,
  isFinalReturn: boolean,
): number {
  assertSafeInteger(saleRoundingAmount, 'saleRoundingAmount');
  return isFinalReturn ? saleRoundingAmount : 0;
}
