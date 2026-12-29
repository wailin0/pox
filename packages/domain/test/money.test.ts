import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  allocateLargestRemainder,
  cashRoundingAmount,
  mulDivHalfUp,
  roundCashAmount,
  roundHalfUpDiv,
  sumSafe,
} from '../src/index.js';

describe('roundHalfUpDiv', () => {
  it('rounds halves away from zero', () => {
    expect(roundHalfUpDiv(5n, 2n)).toBe(3n);
    expect(roundHalfUpDiv(4n, 2n)).toBe(2n);
    expect(roundHalfUpDiv(1n, 3n)).toBe(0n);
    expect(roundHalfUpDiv(2n, 3n)).toBe(1n);
    expect(roundHalfUpDiv(-5n, 2n)).toBe(-3n);
    expect(roundHalfUpDiv(-4n, 2n)).toBe(-2n);
    expect(roundHalfUpDiv(-2n, 3n)).toBe(-1n);
    expect(roundHalfUpDiv(-1n, 3n)).toBe(0n);
  });

  it('rejects a non-positive denominator', () => {
    expect(() => roundHalfUpDiv(1n, 0n)).toThrow(RangeError);
    expect(() => roundHalfUpDiv(1n, -2n)).toThrow(RangeError);
  });

  it('always lands within half a unit of the exact value (property)', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        (numerator, denominator) => {
          const rounded = roundHalfUpDiv(numerator, denominator);
          const error = rounded * denominator - numerator;
          const absoluteError = error < 0n ? -error : error;
          // |rounded - numerator/denominator| <= 1/2
          expect(absoluteError * 2n <= denominator).toBe(true);
          if (numerator === 0n) {
            expect(rounded).toBe(0n);
          } else {
            expect(rounded === 0n || rounded > 0n === numerator > 0n).toBe(true);
          }
        },
      ),
    );
  });
});

describe('mulDivHalfUp', () => {
  it('uses exact integer arithmetic for large values', () => {
    // 9007199254740991 × 999 / 1000 = 8998192055486250.009 → 8998192055486250
    expect(mulDivHalfUp(9_007_199_254_740_991, 999, 1000, 'value')).toBe(8_998_192_055_486_250);
    expect(mulDivHalfUp(5, 1, 2, 'value')).toBe(3);
    expect(mulDivHalfUp(-5, 1, 2, 'value')).toBe(-3);
  });

  it('rejects results outside the safe integer range', () => {
    expect(() => mulDivHalfUp(Number.MAX_SAFE_INTEGER, 2, 1, 'value')).toThrow(RangeError);
    expect(() => mulDivHalfUp(1.5, 1, 1, 'value')).toThrow(RangeError);
  });
});

describe('sumSafe', () => {
  it('rejects overflow and non-integers', () => {
    expect(sumSafe([1, 2, 3])).toBe(6);
    expect(() => sumSafe([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
    expect(() => sumSafe([1.2])).toThrow(RangeError);
  });
});

describe('allocateLargestRemainder', () => {
  it('matches the documented example: 100 across three 1,000 lines gives 34, 33, 33', () => {
    expect(allocateLargestRemainder(100, [1000, 1000, 1000])).toEqual([34, 33, 33]);
  });

  it('breaks remainder ties by lower index and keeps zero weights at zero', () => {
    expect(allocateLargestRemainder(10, [1, 0, 1, 1])).toEqual([4, 0, 3, 3]);
    expect(allocateLargestRemainder(0, [5, 5])).toEqual([0, 0]);
    expect(allocateLargestRemainder(0, [0, 0])).toEqual([0, 0]);
    expect(allocateLargestRemainder(0, [])).toEqual([]);
  });

  it('handles negative totals symmetrically', () => {
    expect(allocateLargestRemainder(-100, [1000, 1000, 1000])).toEqual([-34, -33, -33]);
  });

  it('rejects allocation across zero weights', () => {
    expect(() => allocateLargestRemainder(1, [0, 0])).toThrow(RangeError);
    expect(() => allocateLargestRemainder(1, [])).toThrow(RangeError);
    expect(() => allocateLargestRemainder(1, [-1, 2])).toThrow(RangeError);
  });

  it('shares always sum to the total and stay within one unit of exact proportion (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
        fc.array(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 12 }),
        (total, weights) => {
          const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
          if (weightSum === 0 && total !== 0) {
            expect(() => allocateLargestRemainder(total, weights)).toThrow(RangeError);
            return;
          }
          const shares = allocateLargestRemainder(total, weights);
          expect(shares).toHaveLength(weights.length);
          expect(shares.reduce((sum, share) => sum + share, 0)).toBe(total);

          for (const [index, share] of shares.entries()) {
            const weight = weights[index] ?? 0;
            if (weight === 0) {
              expect(share).toBe(0);
              continue;
            }
            // |share - total×weight/weightSum| < 1
            const error = Math.abs(share * weightSum - total * weight);
            expect(error).toBeLessThan(weightSum);
            if (total >= 0) {
              expect(share).toBeGreaterThanOrEqual(0);
            } else {
              expect(share).toBeLessThanOrEqual(0);
            }
          }
        },
      ),
    );
  });
});

describe('cash rounding', () => {
  it('rounds to the nearest multiple of the unit, ties away from zero', () => {
    expect(roundCashAmount(997, 5)).toBe(995);
    expect(roundCashAmount(998, 5)).toBe(1000);
    expect(roundCashAmount(1002, 5)).toBe(1000);
    expect(roundCashAmount(1003, 5)).toBe(1005);
    expect(roundCashAmount(2, 4)).toBe(4);
    expect(roundCashAmount(6, 4)).toBe(8);
    expect(roundCashAmount(0, 100)).toBe(0);
  });

  it('treats unit 0 and 1 as no rounding', () => {
    expect(roundCashAmount(1234, 0)).toBe(1234);
    expect(roundCashAmount(1234, 1)).toBe(1234);
  });

  it('computes the signed rounding amount', () => {
    expect(cashRoundingAmount(998, 5)).toBe(2);
    expect(cashRoundingAmount(997, 5)).toBe(-2);
    expect(cashRoundingAmount(1000, 100)).toBe(0);
  });

  it('always returns a multiple of the unit within half a unit of the input (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 2, max: 10_000 }),
        (amount, unit) => {
          const rounded = roundCashAmount(amount, unit);
          expect(rounded % unit).toBe(0);
          expect(Math.abs(rounded - amount) * 2).toBeLessThanOrEqual(unit);
          expect(cashRoundingAmount(amount, unit)).toBe(rounded - amount);
        },
      ),
    );
  });
});
