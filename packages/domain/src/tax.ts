/**
 * Tax per line on the discounted base (OFFLINE_ARCHITECTURE §3.1).
 * Rates are basis points (500 = 5%). A rate may be zero.
 */
import { assertNonNegativeInteger, assertSafeInteger, mulDivHalfUp } from './money.js';

export const RATE_SCALE = 10_000;

/**
 * Inclusive: tax = roundHalfUp(base × rateBp / (10000 + rateBp)).
 * Exclusive: tax = roundHalfUp(base × rateBp / 10000).
 */
export function calculateTax(base: number, rateBp: number, inclusive: boolean): number {
  assertNonNegativeInteger(base, 'tax base');
  assertSafeInteger(rateBp, 'rateBp');
  if (rateBp < 0) {
    throw new RangeError('rateBp must be >= 0');
  }
  if (rateBp === 0 || base === 0) {
    return 0;
  }
  if (inclusive) {
    return mulDivHalfUp(base, rateBp, RATE_SCALE + rateBp, 'inclusive tax');
  }
  return mulDivHalfUp(base, rateBp, RATE_SCALE, 'exclusive tax');
}
