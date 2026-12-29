import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { calculateTax } from '../src/index.js';

describe('calculateTax', () => {
  it('exclusive tax: roundHalfUp(base × rate / 10000)', () => {
    expect(calculateTax(1000, 500, false)).toBe(50);
    expect(calculateTax(999, 500, false)).toBe(50); // 49.95 → 50
    expect(calculateTax(990, 500, false)).toBe(50); // 49.5 → 50
    expect(calculateTax(989, 500, false)).toBe(49); // 49.45 → 49
    expect(calculateTax(1000, 0, false)).toBe(0);
    expect(calculateTax(0, 500, false)).toBe(0);
  });

  it('inclusive tax: roundHalfUp(base × rate / (10000 + rate))', () => {
    expect(calculateTax(1000, 500, true)).toBe(48); // 47.619 → 48
    expect(calculateTax(1050, 500, true)).toBe(50); // exactly 5%
    expect(calculateTax(1000, 0, true)).toBe(0);
    expect(calculateTax(0, 500, true)).toBe(0);
  });

  it('rejects invalid inputs', () => {
    expect(() => calculateTax(-1, 500, false)).toThrow(RangeError);
    expect(() => calculateTax(1000, -1, false)).toThrow(RangeError);
    expect(() => calculateTax(10.5, 500, false)).toThrow(RangeError);
  });

  it('property: exclusive tax is the nearest integer to base × rate / 10000', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        (base, rateBp) => {
          const tax = calculateTax(base, rateBp, false);
          const scaled = base * rateBp;
          const floor = Math.floor(scaled / 10_000);
          expect(tax === floor || tax === floor + 1).toBe(true);
          // Distance from the exact value never exceeds half a unit.
          expect(Math.abs(tax * 10_000 - scaled) * 2).toBeLessThanOrEqual(10_000);
        },
      ),
    );
  });

  it('property: inclusive tax never exceeds the base for rates up to 100%', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        (base, rateBp) => {
          const tax = calculateTax(base, rateBp, true);
          expect(tax).toBeGreaterThanOrEqual(0);
          expect(tax).toBeLessThanOrEqual(base);
          // base - tax is the tax-exclusive base; re-adding exclusive tax can differ by rounding only.
          const exclusive = calculateTax(base - tax, rateBp, false);
          expect(Math.abs(exclusive - tax)).toBeLessThanOrEqual(1);
        },
      ),
    );
  });
});
