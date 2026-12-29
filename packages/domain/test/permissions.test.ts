import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISCOUNT_LIMIT_BP,
  MAX_DISCOUNT_LIMIT_BP,
  PERMISSION_CODES,
  SYSTEM_ROLE_PERMISSIONS,
  SYSTEM_ROLES,
  defaultDiscountLimitForRole,
  discountApprovalOutcome,
  effectiveDiscountLimitBp,
  hasPermission,
  isWithinCreditLimit,
  isWithinDiscountLimit,
  maxDiscountFor,
  pricePermissionFor,
  priceSetPermissionFor,
  salePermissionRequirements,
  type DiscountLimitInput,
} from '../src/index.js';

describe('permission catalogue and role defaults', () => {
  it('has no duplicate codes and every system role only uses known codes', () => {
    expect(new Set(PERMISSION_CODES).size).toBe(PERMISSION_CODES.length);
    for (const role of SYSTEM_ROLES) {
      for (const code of SYSTEM_ROLE_PERMISSIONS[role]) {
        expect(PERMISSION_CODES).toContain(code);
      }
    }
  });

  it('Owner holds every permission; Manager holds operational ones only', () => {
    expect([...SYSTEM_ROLE_PERMISSIONS.OWNER].sort()).toEqual([...PERMISSION_CODES].sort());
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'product.price.update')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'sync.resolve')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'report.profit')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'sync.quarantine.decide')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'staff.manage')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'settings.manage')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'subscription.manage')).toBe(false);
  });

  it('Cashier can sell, receive customer payments and take customer payments but cannot give credit or touch prices', () => {
    for (const code of [
      'sale.create',
      'sale.discount',
      'cash.session',
      'customer.manage',
      'customer.payment.receive',
    ] as const) {
      expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.CASHIER, code)).toBe(true);
    }
    for (const code of [
      'customer.credit',
      'customer.credit.manage',
      'product.manage',
      'product.price.set_initial',
      'inventory.adjust',
      'sale.return',
      'report.view',
      'expense.manage',
    ] as const) {
      expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.CASHIER, code)).toBe(false);
    }
  });

  it('Stock clerk manages products, stock and purchasing but does not sell or price', () => {
    for (const code of [
      'product.manage',
      'inventory.adjust',
      'inventory.transfer',
      'purchase.manage',
      'supplier.manage',
    ] as const) {
      expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.STOCK_CLERK, code)).toBe(true);
    }
    for (const code of [
      'sale.create',
      'cash.session',
      'product.price.set_initial',
      'product.cost.update',
      'expense.manage',
    ] as const) {
      expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.STOCK_CLERK, code)).toBe(false);
    }
  });
});

describe('discount limits', () => {
  it('has the ADR-45 defaults and 0 for unknown roles', () => {
    expect(DEFAULT_DISCOUNT_LIMIT_BP).toEqual({
      OWNER: 10_000,
      MANAGER: 2_000,
      CASHIER: 500,
      STOCK_CLERK: 0,
    });
    expect(defaultDiscountLimitForRole('OWNER')).toBe(10_000);
    expect(defaultDiscountLimitForRole('MANAGER')).toBe(2_000);
    expect(defaultDiscountLimitForRole('CASHIER')).toBe(500);
    expect(defaultDiscountLimitForRole('STOCK_CLERK')).toBe(0);
    expect(defaultDiscountLimitForRole('CUSTOM')).toBe(0);
  });

  it('takes the highest limit among a member’s branch roles; unset roles count as 0', () => {
    expect(effectiveDiscountLimitBp(['r1', 'r2', 'r3'], { r1: 500, r2: 2000 })).toBe(2000);
    expect(effectiveDiscountLimitBp(['r1', 'r2'], { r1: 500 })).toBe(500);
    expect(effectiveDiscountLimitBp(['r1'], {})).toBe(0);
    expect(effectiveDiscountLimitBp([], {})).toBe(0);
    expect(() => effectiveDiscountLimitBp(['r1'], { r1: -1 })).toThrow(RangeError);
    expect(() => effectiveDiscountLimitBp(['r1'], { r1: MAX_DISCOUNT_LIMIT_BP + 1 })).toThrow(
      RangeError,
    );
  });

  it('computes floor(amount × limitBp / 10000)', () => {
    expect(maxDiscountFor(1000, 500)).toBe(50);
    expect(maxDiscountFor(999, 500)).toBe(49);
    expect(maxDiscountFor(1999, 2000)).toBe(399);
    expect(maxDiscountFor(1000, 10_000)).toBe(1000);
    expect(maxDiscountFor(1000, 0)).toBe(0);
  });

  it('checks both the per-line limit and the total discount limit (Cashier 5%)', () => {
    const check = (input: DiscountLimitInput, limitBp = 500): boolean =>
      isWithinDiscountLimit(limitBp, input);

    // At the limit: line 1000 × 5% = 50, total 50 ≤ floor(1000 × 5%) = 50
    expect(check({ lineGross: [1000], lineDiscounts: [50], orderDiscountTotal: 0 })).toBe(true);
    // One unit above the line limit
    expect(check({ lineGross: [1000], lineDiscounts: [51], orderDiscountTotal: 0 })).toBe(false);
    // No line discount, but the order discount is one unit above the total limit
    expect(check({ lineGross: [1000], lineDiscounts: [0], orderDiscountTotal: 51 })).toBe(false);
    // Total at the limit over two lines: 2000 × 5% = 100 = 40 + 40 + 20
    expect(
      check({ lineGross: [1000, 1000], lineDiscounts: [40, 40], orderDiscountTotal: 20 }),
    ).toBe(true);
    expect(
      check({ lineGross: [1000, 1000], lineDiscounts: [40, 40], orderDiscountTotal: 21 }),
    ).toBe(false);
    // Per-line check can fail even if the total would fit: 999 × 5% floors to 49
    expect(
      check({ lineGross: [999, 100_000], lineDiscounts: [50, 0], orderDiscountTotal: 0 }),
    ).toBe(false);
    // Owner 100%: a line may be fully discounted but no more
    expect(
      check({ lineGross: [1000, 500], lineDiscounts: [1000, 500], orderDiscountTotal: 0 }, 10_000),
    ).toBe(true);
    expect(check({ lineGross: [1000], lineDiscounts: [1001], orderDiscountTotal: 0 }, 10_000)).toBe(
      false,
    );
    // Limit 0 allows no discount
    expect(check({ lineGross: [1000], lineDiscounts: [1], orderDiscountTotal: 0 }, 0)).toBe(false);
    expect(check({ lineGross: [1000], lineDiscounts: [0], orderDiscountTotal: 0 }, 0)).toBe(true);
  });

  it('rejects malformed check input and invalid limits', () => {
    expect(() =>
      isWithinDiscountLimit(-1, { lineGross: [1000], lineDiscounts: [0], orderDiscountTotal: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      isWithinDiscountLimit(10_001, {
        lineGross: [1000],
        lineDiscounts: [0],
        orderDiscountTotal: 0,
      }),
    ).toThrow(RangeError);
    expect(() =>
      isWithinDiscountLimit(500, { lineGross: [1000], lineDiscounts: [], orderDiscountTotal: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      isWithinDiscountLimit(500, { lineGross: [1000], lineDiscounts: [0], orderDiscountTotal: -1 }),
    ).toThrow(RangeError);
  });

  it('requires approval only when the actor’s limit is insufficient and an approver covers it', () => {
    const tenPercent: DiscountLimitInput = {
      lineGross: [1000],
      lineDiscounts: [100],
      orderDiscountTotal: 0,
    };

    // Cashier (5%) gives 10%: needs approval
    expect(discountApprovalOutcome(500, [2000], tenPercent)).toEqual({
      allowed: true,
      approvalRequired: true,
      limitBp: 2000,
    });
    // Manager (20%) can do it alone
    expect(discountApprovalOutcome(2000, [], tenPercent)).toEqual({
      allowed: true,
      approvalRequired: false,
      limitBp: 2000,
    });
    // No approver with enough limit
    expect(discountApprovalOutcome(500, [500, 1000 - 1], tenPercent)).toEqual({
      allowed: false,
      approvalRequired: true,
      limitBp: null,
    });
    // Highest qualifying approver limit is reported when several qualify
    expect(discountApprovalOutcome(500, [900, 1000, 5000], tenPercent)).toEqual({
      allowed: true,
      approvalRequired: true,
      limitBp: 5000,
    });
  });
});

describe('price rules (ADR-43)', () => {
  it('maps price actions to their permission codes', () => {
    expect(pricePermissionFor('RETAIL_INITIAL')).toBe('product.price.set_initial');
    expect(pricePermissionFor('RETAIL_UPDATE')).toBe('product.price.update');
    expect(pricePermissionFor('WHOLESALE')).toBe('product.price.wholesale');
    expect(pricePermissionFor('COST')).toBe('product.cost.update');
  });

  it('decides first retail price versus change and branch override', () => {
    expect(
      priceSetPermissionFor({
        priceType: 'RETAIL',
        hasExistingTargetPrice: false,
        hasBaseRetailPrice: false,
      }),
    ).toBe('product.price.set_initial');
    expect(
      priceSetPermissionFor({
        priceType: 'RETAIL',
        hasExistingTargetPrice: true,
        hasBaseRetailPrice: true,
      }),
    ).toBe('product.price.update');
    // A branch price that overrides an organization-level retail price is an update
    expect(
      priceSetPermissionFor({
        priceType: 'RETAIL',
        hasExistingTargetPrice: false,
        hasBaseRetailPrice: true,
      }),
    ).toBe('product.price.update');
    // Wholesale prices always need the wholesale code
    expect(
      priceSetPermissionFor({
        priceType: 'WHOLESALE',
        hasExistingTargetPrice: false,
        hasBaseRetailPrice: false,
      }),
    ).toBe('product.price.wholesale');
  });
});

describe('credit and sale requirements', () => {
  it('checks credit limits, with null meaning no limit', () => {
    expect(isWithinCreditLimit(40_000, 50_000, 10_000)).toBe(true);
    expect(isWithinCreditLimit(40_001, 50_000, 10_000)).toBe(false);
    expect(isWithinCreditLimit(0, 0, 1)).toBe(false);
    expect(isWithinCreditLimit(1_000_000, null, 500_000)).toBe(true);
    expect(() => isWithinCreditLimit(-1, 50_000, 10_000)).toThrow(RangeError);
    expect(() => isWithinCreditLimit(0, -1, 0)).toThrow(RangeError);
  });

  it('lists the permissions a sale relies on', () => {
    expect(
      salePermissionRequirements({ hasDiscount: false, creditAmount: 0, creditWithinLimit: true }),
    ).toEqual(['sale.create']);
    expect(
      salePermissionRequirements({ hasDiscount: true, creditAmount: 0, creditWithinLimit: true }),
    ).toEqual(['sale.create', 'sale.discount']);
    expect(
      salePermissionRequirements({
        hasDiscount: true,
        creditAmount: 1000,
        creditWithinLimit: true,
      }),
    ).toEqual(['sale.create', 'sale.discount', 'customer.credit']);
    expect(
      salePermissionRequirements({
        hasDiscount: false,
        creditAmount: 1000,
        creditWithinLimit: false,
      }),
    ).toEqual(['sale.create', 'customer.credit', 'customer.credit.manage']);
  });
});
