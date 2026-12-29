import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  calculateSale,
  calculateSalePayments,
  cumulativeReturnRefund,
  finalReturnRoundingRefund,
  lineGrossAmount,
  resolveDiscountAmount,
  returnRefund,
  type DiscountInput,
  type SaleLineInput,
} from '../src/index.js';

const line = (
  unitPrice: number,
  qtyMilli = 1000,
  extra: Partial<SaleLineInput> = {},
): SaleLineInput => ({
  unitPrice,
  qtyMilli,
  ...extra,
});

describe('line gross and discounts', () => {
  it('computes lineGross = roundHalfUp(unitPrice × qtyMilli / 1000)', () => {
    expect(lineGrossAmount(500, 2000)).toBe(1000);
    expect(lineGrossAmount(333, 1500)).toBe(500); // 499.5 → 500
    expect(lineGrossAmount(333, 500)).toBe(167); // 166.5 → 167
    expect(lineGrossAmount(0, 1000)).toBe(0);
  });

  it('resolves AMOUNT and PERCENT discounts (percent in basis points)', () => {
    expect(resolveDiscountAmount(1000, null)).toBe(0);
    expect(resolveDiscountAmount(1000, { kind: 'AMOUNT', value: 250 })).toBe(250);
    expect(resolveDiscountAmount(1000, { kind: 'PERCENT', value: 500 })).toBe(50);
    expect(resolveDiscountAmount(999, { kind: 'PERCENT', value: 500 })).toBe(50); // 49.95 → 50
    expect(resolveDiscountAmount(1000, { kind: 'PERCENT', value: 10_000 })).toBe(1000);
    expect(resolveDiscountAmount(1000, { kind: 'PERCENT', value: 0 })).toBe(0);
  });

  it('rejects discounts that cannot apply', () => {
    expect(() => resolveDiscountAmount(1000, { kind: 'AMOUNT', value: 1001 })).toThrow(RangeError);
    expect(() => resolveDiscountAmount(1000, { kind: 'AMOUNT', value: -1 })).toThrow(RangeError);
    expect(() => resolveDiscountAmount(1000, { kind: 'PERCENT', value: 10_001 })).toThrow(
      RangeError,
    );
    expect(() => lineGrossAmount(-1, 1000)).toThrow(RangeError);
    expect(() => lineGrossAmount(100, 0)).toThrow(RangeError);
    expect(() => calculateSale([])).toThrow(RangeError);
  });
});

describe('calculateSale', () => {
  it('matches the documented example: three 1,000 lines with 100 order discount → 34, 33, 33', () => {
    const sale = calculateSale([line(1000), line(1000), line(1000)], {
      kind: 'AMOUNT',
      value: 100,
    });
    expect(sale.lines.map((item) => item.orderDiscountShare)).toEqual([34, 33, 33]);
    expect(sale.lines.map((item) => item.taxableBase)).toEqual([966, 967, 967]);
    expect(sale.subtotal).toBe(3000);
    expect(sale.lineDiscountTotal).toBe(0);
    expect(sale.orderDiscountTotal).toBe(100);
    expect(sale.taxTotal).toBe(0);
    expect(sale.taxAdded).toBe(0);
    expect(sale.totalBeforeRounding).toBe(2900);
    expect(sale.lines.reduce((sum, item) => sum + item.netTotal, 0)).toBe(2900);
  });

  it('applies line discounts before the order discount, and order PERCENT to the post-line-discount sum', () => {
    const sale = calculateSale(
      [
        line(1000, 1000, { lineDiscount: { kind: 'PERCENT', value: 1000 } }), // 10% → 100 off
        line(2000), // 2000
      ],
      { kind: 'PERCENT', value: 1000 }, // 10% of (900 + 2000) = 290
    );
    expect(sale.lines[0]?.discountAmount).toBe(100);
    expect(sale.lines[0]?.lineAfterDiscount).toBe(900);
    expect(sale.orderDiscountTotal).toBe(290);
    // 290 × 900 / 2900 = 90 and 290 × 2000 / 2900 = 200 exactly
    expect(sale.lines.map((item) => item.orderDiscountShare)).toEqual([90, 200]);
    expect(sale.lineDiscountTotal).toBe(100);
    expect(sale.totalBeforeRounding).toBe(3000 - 100 - 290);
  });

  it('computes exclusive tax on the discounted base', () => {
    const sale = calculateSale([line(1000, 1000, { taxRateBp: 500, taxInclusive: false })]);
    expect(sale.lines[0]?.taxAmount).toBe(50);
    expect(sale.lines[0]?.netTotal).toBe(1050);
    expect(sale.taxTotal).toBe(50);
    expect(sale.taxAdded).toBe(50);
    expect(sale.totalBeforeRounding).toBe(1050);
  });

  it('computes inclusive tax inside the base and does not add it again', () => {
    const sale = calculateSale([line(1000, 1000, { taxRateBp: 500, taxInclusive: true })]);
    expect(sale.lines[0]?.taxAmount).toBe(48);
    expect(sale.lines[0]?.netTotal).toBe(1000);
    expect(sale.taxTotal).toBe(48);
    expect(sale.taxAdded).toBe(0);
    expect(sale.totalBeforeRounding).toBe(1000);
  });

  it('mixes inclusive and exclusive lines and applies tax after order discount shares', () => {
    const sale = calculateSale(
      [
        line(1050, 1000, { taxRateBp: 500, taxInclusive: true }),
        line(1000, 1000, { taxRateBp: 500, taxInclusive: false }),
      ],
      { kind: 'AMOUNT', value: 50 },
    );
    // 50 × 1050 / 2050 = 25.61 and 50 × 1000 / 2050 = 24.39: largest remainder gives 26 and 24
    // Inclusive base 1024 → tax round(48.76) = 49, net 1024; exclusive base 976 → tax round(48.8) = 49, net 1025
    expect(sale.lines.map((item) => item.orderDiscountShare)).toEqual([26, 24]);
    expect(sale.lines[0]).toMatchObject({ taxableBase: 1024, taxAmount: 49, netTotal: 1024 });
    expect(sale.lines[1]).toMatchObject({ taxableBase: 976, taxAmount: 49, netTotal: 1025 });
    expect(sale.taxTotal).toBe(98);
    expect(sale.taxAdded).toBe(49);
    expect(sale.totalBeforeRounding).toBe(2050 - 50 + 49);
    expect(sale.totalBeforeRounding).toBe(sale.lines.reduce((sum, item) => sum + item.netTotal, 0));
  });

  it('allows a 100% order discount, producing a zero total', () => {
    const sale = calculateSale([line(1200), line(800)], { kind: 'PERCENT', value: 10_000 });
    expect(sale.orderDiscountTotal).toBe(2000);
    expect(sale.totalBeforeRounding).toBe(0);
    expect(sale.lines.every((item) => item.taxableBase === 0 && item.netTotal === 0)).toBe(true);
  });

  it('rejects an order discount larger than the discounted lines', () => {
    expect(() =>
      calculateSale([line(1000, 1000, { lineDiscount: { kind: 'AMOUNT', value: 400 } })], {
        kind: 'AMOUNT',
        value: 601,
      }),
    ).toThrow(RangeError);
  });

  it('property: shares and net totals add up exactly for random sales', () => {
    const percent = fc.record({
      kind: fc.constant('PERCENT' as const),
      value: fc.integer({ min: 0, max: 10_000 }),
    });
    const discountArb: fc.Arbitrary<DiscountInput | null> = fc.option(percent, { nil: null });
    const lineArb = fc.record({
      unitPrice: fc.integer({ min: 0, max: 500_000 }),
      qtyMilli: fc.integer({ min: 1, max: 20_000 }),
      lineDiscount: discountArb,
      taxRateBp: fc.integer({ min: 0, max: 2_500 }),
      taxInclusive: fc.boolean(),
    });

    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 8 }),
        fc.option(percent, { nil: null }),
        (lines, orderDiscount) => {
          const sale = calculateSale(lines, orderDiscount);

          const shareSum = sale.lines.reduce((sum, item) => sum + item.orderDiscountShare, 0);
          expect(shareSum).toBe(sale.orderDiscountTotal);

          const netSum = sale.lines.reduce((sum, item) => sum + item.netTotal, 0);
          expect(netSum).toBe(sale.totalBeforeRounding);

          expect(sale.subtotal).toBe(sale.lines.reduce((sum, item) => sum + item.grossAmount, 0));
          expect(sale.lineDiscountTotal).toBe(
            sale.lines.reduce((sum, item) => sum + item.discountAmount, 0),
          );
          expect(sale.taxTotal).toBe(sale.lines.reduce((sum, item) => sum + item.taxAmount, 0));
          expect(sale.totalBeforeRounding).toBe(
            sale.subtotal - sale.lineDiscountTotal - sale.orderDiscountTotal + sale.taxAdded,
          );

          for (const [index, item] of sale.lines.entries()) {
            expect(item.discountAmount).toBeGreaterThanOrEqual(0);
            expect(item.discountAmount).toBeLessThanOrEqual(item.grossAmount);
            expect(item.lineAfterDiscount).toBe(item.grossAmount - item.discountAmount);
            expect(item.orderDiscountShare).toBeGreaterThanOrEqual(0);
            expect(item.orderDiscountShare).toBeLessThanOrEqual(item.lineAfterDiscount);
            expect(item.taxableBase).toBe(item.lineAfterDiscount - item.orderDiscountShare);
            expect(item.taxAmount).toBeGreaterThanOrEqual(0);
            const input = lines[index];
            if (input?.taxInclusive) {
              expect(item.netTotal).toBe(item.taxableBase);
            } else {
              expect(item.netTotal).toBe(item.taxableBase + item.taxAmount);
            }
          }
        },
      ),
    );
  });
});

describe('calculateSalePayments', () => {
  it('computes change for cash with no rounding', () => {
    const result = calculateSalePayments({
      totalBeforeRounding: 2200,
      nonCashTotal: 0,
      creditAmount: 0,
      cashTendered: 5000,
    });
    expect(result).toEqual({
      total: 2200,
      cashDue: 2200,
      roundingAmount: 0,
      cashAmount: 2200,
      paidTotal: 2200,
      creditAmount: 0,
      changeGiven: 2800,
    });
  });

  it('defaults cash tendered to the exact cash amount', () => {
    const result = calculateSalePayments({
      totalBeforeRounding: 1000,
      nonCashTotal: 0,
      creditAmount: 0,
    });
    expect(result.cashAmount).toBe(1000);
    expect(result.changeGiven).toBe(0);
  });

  it('splits cash, non-cash and credit, rounding only the cash portion', () => {
    const result = calculateSalePayments({
      totalBeforeRounding: 2200,
      nonCashTotal: 700,
      creditAmount: 500,
      cashTendered: 5000,
      cashRoundingUnit: 100,
    });
    expect(result.cashDue).toBe(1000);
    expect(result.roundingAmount).toBe(0);
    expect(result.cashAmount).toBe(1000);
    expect(result.changeGiven).toBe(4000);
    expect(result.paidTotal).toBe(1700);
    expect(result.paidTotal + result.creditAmount).toBe(result.total);
  });

  it('rounds the cash portion up and down', () => {
    const up = calculateSalePayments({
      totalBeforeRounding: 1003,
      nonCashTotal: 0,
      creditAmount: 0,
      cashRoundingUnit: 5,
    });
    expect(up.roundingAmount).toBe(2);
    expect(up.cashAmount).toBe(1005);
    expect(up.total).toBe(1005);

    const down = calculateSalePayments({
      totalBeforeRounding: 1002,
      nonCashTotal: 0,
      creditAmount: 0,
      cashRoundingUnit: 5,
    });
    expect(down.roundingAmount).toBe(-2);
    expect(down.cashAmount).toBe(1000);
    expect(down.total).toBe(1000);
    expect(down.paidTotal).toBe(1000);
  });

  it('rounds the cash due after non-cash and credit are subtracted', () => {
    const result = calculateSalePayments({
      totalBeforeRounding: 5003,
      nonCashTotal: 2001,
      creditAmount: 1000,
      cashTendered: 3000,
      cashRoundingUnit: 5,
    });
    expect(result.cashDue).toBe(2002);
    expect(result.roundingAmount).toBe(-2);
    expect(result.cashAmount).toBe(2000);
    expect(result.total).toBe(5001);
    expect(result.changeGiven).toBe(1000);
    expect(result.paidTotal).toBe(4001);
    expect(result.paidTotal + result.creditAmount).toBe(result.total);
  });

  it('rejects over-allocation, under-tendered cash and invalid input', () => {
    expect(() =>
      calculateSalePayments({ totalBeforeRounding: 1000, nonCashTotal: 600, creditAmount: 401 }),
    ).toThrow(RangeError);
    expect(() =>
      calculateSalePayments({
        totalBeforeRounding: 1000,
        nonCashTotal: 0,
        creditAmount: 0,
        cashTendered: 999,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateSalePayments({ totalBeforeRounding: 1000, nonCashTotal: -1, creditAmount: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      calculateSalePayments({
        totalBeforeRounding: 1000,
        nonCashTotal: 0,
        creditAmount: 0,
        cashRoundingUnit: -5,
      }),
    ).toThrow(RangeError);
  });

  it('property: paidTotal + creditAmount = total and rounding applies only to cash', () => {
    const unitArb = fc.constantFrom(0, 1, 5, 10, 50, 100, 1000);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        unitArb,
        fc.integer({ min: 0, max: 5_000_000 }),
        (totalBeforeRounding, nonCashRaw, creditRaw, unit, extraTendered) => {
          const nonCashTotal = nonCashRaw % (totalBeforeRounding + 1);
          const creditAmount = creditRaw % (totalBeforeRounding - nonCashTotal + 1);
          const cashDue = totalBeforeRounding - nonCashTotal - creditAmount;
          const extraChange = extraTendered % 1000;
          const cashTendered =
            unit > 0 ? Math.ceil((cashDue + extraChange) / unit) * unit : cashDue + extraChange;

          const result = calculateSalePayments({
            totalBeforeRounding,
            nonCashTotal,
            creditAmount,
            cashTendered,
            cashRoundingUnit: unit,
          });

          expect(result.cashDue).toBe(cashDue);
          // Rounding only affects the cash part, not non-cash or credit.
          expect(result.total).toBe(result.cashAmount + nonCashTotal + creditAmount);
          expect(result.paidTotal).toBe(result.cashAmount + nonCashTotal);
          expect(result.paidTotal + result.creditAmount).toBe(result.total);
          expect(result.total - totalBeforeRounding).toBe(result.roundingAmount);
          expect(result.changeGiven).toBe(cashTendered - result.cashAmount);
          expect(result.changeGiven).toBeGreaterThanOrEqual(0);
          if (unit > 0) {
            expect(result.cashAmount % unit).toBe(0);
            expect(Math.abs(result.roundingAmount) * 2).toBeLessThanOrEqual(unit);
          } else {
            expect(result.roundingAmount).toBe(0);
            expect(result.cashAmount).toBe(cashDue);
          }
        },
      ),
    );
  });
});

describe('return refunds', () => {
  it('prorates by quantity with cumulative half-up rounding', () => {
    expect(cumulativeReturnRefund(1000, 3000, 0)).toBe(0);
    expect(cumulativeReturnRefund(1000, 3000, 1000)).toBe(333);
    expect(cumulativeReturnRefund(1000, 3000, 2000)).toBe(667);
    expect(cumulativeReturnRefund(1000, 3000, 3000)).toBe(1000);
  });

  it('returning units one at a time refunds 333, 334, 333 and sums to the exact net total', () => {
    let refunded = 0;
    const refunds: number[] = [];
    for (let unit = 0; unit < 3; unit += 1) {
      const refund = returnRefund(1000, 3000, unit * 1000, 1000);
      refunds.push(refund);
      refunded += refund;
    }
    expect(refunds).toEqual([333, 334, 333]);
    expect(refunded).toBe(1000);
  });

  it('refunds the exact remaining amount on the last partial return', () => {
    expect(returnRefund(1000, 3000, 2000, 1000)).toBe(333);
    expect(returnRefund(1001, 3000, 1000, 2000)).toBe(667);
    expect(returnRefund(1, 1000, 0, 1000)).toBe(1);
  });

  it('rejects returns beyond the sold quantity', () => {
    expect(() => returnRefund(1000, 3000, 2000, 1001)).toThrow(RangeError);
    expect(() => returnRefund(1000, 3000, 3000, 1)).toThrow(RangeError);
    expect(() => returnRefund(1000, 3000, 0, 0)).toThrow(RangeError);
    expect(() => cumulativeReturnRefund(1000, 3000, 3001)).toThrow(RangeError);
    expect(() => cumulativeReturnRefund(1000, 0, 0)).toThrow(RangeError);
  });

  it('refunds the sale rounding amount only with the final return', () => {
    expect(finalReturnRoundingRefund(3, false)).toBe(0);
    expect(finalReturnRoundingRefund(3, true)).toBe(3);
    expect(finalReturnRoundingRefund(-2, true)).toBe(-2);
  });

  it('property: any sequence of partial returns sums exactly to the line net total', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.array(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 12 }),
        (netTotal, lineQty, picks) => {
          let alreadyReturned = 0;
          let refunded = 0;
          let step = 0;
          while (alreadyReturned < lineQty) {
            const remaining = lineQty - alreadyReturned;
            const pick = picks[step % picks.length] ?? 0;
            const returning = 1 + (pick % remaining);
            const refund = returnRefund(netTotal, lineQty, alreadyReturned, returning);
            expect(refund).toBeGreaterThanOrEqual(0);
            expect(refund).toBeLessThanOrEqual(netTotal - refunded);
            refunded += refund;
            alreadyReturned += returning;
            step += 1;
          }
          expect(alreadyReturned).toBe(lineQty);
          expect(refunded).toBe(netTotal);
        },
      ),
    );
  });
});
