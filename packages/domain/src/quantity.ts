/**
 * Quantity and cost helpers. Quantities use thousandths (qtyMilli), unit costs and
 * average costs use ten-thousandths (…E4). Never floating point.
 */
import {
  assertNonNegativeInteger,
  assertSafeInteger,
  mulDivHalfUp,
  roundHalfUpDiv,
  toSafeInteger,
} from './money.js';

export const QTY_SCALE = 1_000;
export const COST_SCALE = 10_000;

/**
 * Converts a quantity in a sellable unit into base units:
 * roundHalfUp(qtyMilli × factorMilli / 1000). factorMilli must be > 0.
 */
export function toBaseQtyMilli(qtyMilli: number, factorMilli: number): number {
  assertSafeInteger(qtyMilli, 'qtyMilli');
  assertSafeInteger(factorMilli, 'factorMilli');
  if (factorMilli <= 0) {
    throw new RangeError('factorMilli must be > 0');
  }
  return mulDivHalfUp(qtyMilli, factorMilli, QTY_SCALE, 'base quantity');
}

/**
 * Moving average cost after receiving `receiptQtyMilli` at `receiptUnitCostE4`.
 * If stock before is zero or negative the average becomes the receipt cost
 * (DATABASE_SCHEMA §7). Result is rounded half up to the nearest E4 unit.
 */
export function movingAverageCostE4(
  stockBeforeQtyMilli: number,
  averageCostE4: number | null,
  receiptQtyMilli: number,
  receiptUnitCostE4: number,
): number {
  assertSafeInteger(stockBeforeQtyMilli, 'stockBeforeQtyMilli');
  assertNonNegativeInteger(receiptQtyMilli, 'receiptQtyMilli');
  assertNonNegativeInteger(receiptUnitCostE4, 'receiptUnitCostE4');
  if (receiptQtyMilli === 0) {
    throw new RangeError('receiptQtyMilli must be > 0');
  }
  if (stockBeforeQtyMilli <= 0) {
    return receiptUnitCostE4;
  }
  if (averageCostE4 === null) {
    throw new RangeError('averageCostE4 is required when stock before is positive');
  }
  assertNonNegativeInteger(averageCostE4, 'averageCostE4');

  const before = BigInt(stockBeforeQtyMilli);
  const receipt = BigInt(receiptQtyMilli);
  const numerator = before * BigInt(averageCostE4) + receipt * BigInt(receiptUnitCostE4);
  return toSafeInteger(roundHalfUpDiv(numerator, before + receipt), 'moving average cost');
}
