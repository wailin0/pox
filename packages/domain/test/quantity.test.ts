import { describe, expect, it } from 'vitest';
import { movingAverageCostE4, toBaseQtyMilli } from '../src/index.js';

describe('toBaseQtyMilli', () => {
  it('converts a quantity in a sellable unit to base units', () => {
    expect(toBaseQtyMilli(2000, 1000)).toBe(2000);
    expect(toBaseQtyMilli(2000, 12_000)).toBe(24_000); // 2 boxes of 12
    expect(toBaseQtyMilli(500, 12_000)).toBe(6000); // half a box of 12
  });

  it('rounds half up to thousandths', () => {
    expect(toBaseQtyMilli(333, 1500)).toBe(500); // 0.333 × 1.5 = 0.4995 → 0.500
    expect(toBaseQtyMilli(-333, 1500)).toBe(-500);
  });

  it('rejects a non-positive factor', () => {
    expect(() => toBaseQtyMilli(1000, 0)).toThrow(RangeError);
    expect(() => toBaseQtyMilli(1000, -1000)).toThrow(RangeError);
  });
});

describe('movingAverageCostE4', () => {
  it('averages existing stock value with the receipt value', () => {
    // 10 units at 1,000.0000 + 5 units at 1,300.0000 = 15 units at 1,100.0000
    expect(movingAverageCostE4(10_000, 10_000_000, 5_000, 13_000_000)).toBe(11_000_000);
  });

  it('uses the receipt cost when stock before is zero or negative', () => {
    expect(movingAverageCostE4(0, null, 5_000, 13_000_000)).toBe(13_000_000);
    expect(movingAverageCostE4(-2_000, 10_000_000, 5_000, 13_000_000)).toBe(13_000_000);
    expect(movingAverageCostE4(0, 10_000_000, 5_000, 13_000_000)).toBe(13_000_000);
  });

  it('rounds half up and rejects invalid input', () => {
    // (1×1 + 2×2)/3 = 1.6667 in E4 units (using unit amounts scaled)
    expect(movingAverageCostE4(1_000, 10_000, 2_000, 20_000)).toBe(16_667);
    expect(() => movingAverageCostE4(1_000, null, 2_000, 20_000)).toThrow(RangeError);
    expect(() => movingAverageCostE4(1_000, 10_000, 0, 20_000)).toThrow(RangeError);
    expect(() => movingAverageCostE4(1_000, 10_000, 1_000, -1)).toThrow(RangeError);
  });
});
