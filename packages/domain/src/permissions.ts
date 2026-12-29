/**
 * Permission catalogue, system role defaults, discount limits and price rules.
 * Source: SECURITY.md §3 (ADR-40, 41, 43, 44, 45). The same functions run on the
 * device for user experience and on the server for enforcement.
 */
import { assertNonNegativeInteger, assertSafeInteger, sumSafe, toSafeInteger } from './money.js';

export const PERMISSION_CODES = [
  'sale.create',
  'sale.discount',
  'sale.return',
  'sale.refund',
  'cash.session',
  'cash.movement',
  'customer.manage',
  'customer.credit',
  'customer.credit.manage',
  'customer.payment.receive',
  'supplier.manage',
  'supplier.payment.record',
  'ledger.adjust',
  'product.manage',
  'product.price.set_initial',
  'product.price.update',
  'product.cost.update',
  'product.price.wholesale',
  'inventory.adjust',
  'inventory.transfer',
  'purchase.manage',
  'expense.manage',
  'report.view',
  'report.profit',
  'sync.resolve',
  'sync.quarantine.decide',
  'staff.manage',
  'device.manage',
  'settings.manage',
  'audit.view',
  'role.manage',
  'subscription.manage',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export const SYSTEM_ROLES = ['OWNER', 'MANAGER', 'CASHIER', 'STOCK_CLERK'] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

/**
 * Default grants for the four seeded system roles (SECURITY.md §3).
 * Codes marked "proposed" there (credit, payment, pricing, quarantine) are applied
 * as the working default until the product owner confirms them.
 */
export const SYSTEM_ROLE_PERMISSIONS = {
  OWNER: PERMISSION_CODES,
  MANAGER: [
    'sale.create',
    'sale.discount',
    'sale.return',
    'sale.refund',
    'cash.session',
    'cash.movement',
    'customer.manage',
    'customer.credit',
    'customer.credit.manage',
    'customer.payment.receive',
    'supplier.manage',
    'supplier.payment.record',
    'ledger.adjust',
    'product.manage',
    'product.price.set_initial',
    'product.price.update',
    'product.cost.update',
    'product.price.wholesale',
    'inventory.adjust',
    'inventory.transfer',
    'purchase.manage',
    'expense.manage',
    'report.view',
    'sync.resolve',
  ],
  CASHIER: [
    'sale.create',
    'sale.discount',
    'cash.session',
    'customer.manage',
    'customer.payment.receive',
  ],
  STOCK_CLERK: [
    'product.manage',
    'inventory.adjust',
    'inventory.transfer',
    'purchase.manage',
    'supplier.manage',
  ],
} as const satisfies Record<SystemRole, readonly PermissionCode[]>;

export function isPermissionCode(value: string): value is PermissionCode {
  return (PERMISSION_CODES as readonly string[]).includes(value);
}

export function hasPermission(granted: readonly string[], required: PermissionCode): boolean {
  return granted.includes(required);
}

/** Default discount limits in basis points (ADR-45): Owner 100%, Manager 20%, Cashier 5%. */
export const DEFAULT_DISCOUNT_LIMIT_BP = {
  OWNER: 10_000,
  MANAGER: 2_000,
  CASHIER: 500,
  STOCK_CLERK: 0,
} as const satisfies Record<SystemRole, number>;

export const MAX_DISCOUNT_LIMIT_BP = 10_000;

export function isDiscountLimitBp(value: number, label = 'limitBp'): number {
  assertSafeInteger(value, label);
  if (value < 0 || value > MAX_DISCOUNT_LIMIT_BP) {
    throw new RangeError(`${label} must be within 0..${MAX_DISCOUNT_LIMIT_BP}`);
  }
  return value;
}

export function defaultDiscountLimitForRole(roleName: string): number {
  if ((SYSTEM_ROLES as readonly string[]).includes(roleName)) {
    return DEFAULT_DISCOUNT_LIMIT_BP[roleName as SystemRole];
  }
  return 0;
}

/**
 * A member's limit is the highest limit among their roles for the branch.
 * A role with no `sales.discountLimit.{roleId}` setting has limit 0.
 */
export function effectiveDiscountLimitBp(
  roleIds: readonly string[],
  limitByRoleId: Readonly<Record<string, number | undefined>>,
): number {
  let highest = 0;
  for (const roleId of roleIds) {
    const value = limitByRoleId[roleId];
    if (value !== undefined) {
      isDiscountLimitBp(value, `discount limit for role ${roleId}`);
      if (value > highest) {
        highest = value;
      }
    }
  }
  return highest;
}

/** floor(amount × limitBp / 10000) with a BigInt intermediate. */
export function maxDiscountFor(amount: number, limitBp: number): number {
  assertNonNegativeInteger(amount, 'amount');
  isDiscountLimitBp(limitBp);
  return toSafeInteger((BigInt(amount) * BigInt(limitBp)) / 10_000n, 'maximum discount');
}

export interface DiscountLimitInput {
  readonly lineGross: readonly number[];
  readonly lineDiscounts: readonly number[];
  readonly orderDiscountTotal: number;
}

export interface DiscountLimitCheck extends DiscountLimitInput {
  readonly subtotal: number;
  readonly totalDiscount: number;
}

export function toDiscountLimitCheck(input: DiscountLimitInput): DiscountLimitCheck {
  if (input.lineGross.length !== input.lineDiscounts.length) {
    throw new RangeError('lineGross and lineDiscounts must have the same length');
  }
  const lineGross = input.lineGross.map((value, index) =>
    assertNonNegativeInteger(value, `lineGross[${index}]`),
  );
  const lineDiscounts = input.lineDiscounts.map((value, index) =>
    assertNonNegativeInteger(value, `lineDiscounts[${index}]`),
  );
  assertNonNegativeInteger(input.orderDiscountTotal, 'orderDiscountTotal');
  const subtotal = sumSafe(lineGross, 'subtotal');
  const totalDiscount = sumSafe([...lineDiscounts, input.orderDiscountTotal], 'total discount');
  return {
    lineGross,
    lineDiscounts,
    orderDiscountTotal: input.orderDiscountTotal,
    subtotal,
    totalDiscount,
  };
}

/**
 * Within limit when every line discount ≤ floor(lineGross × L / 10000) and all
 * discounts together (line + order) ≤ floor(subtotal × L / 10000).
 */
export function isWithinDiscountLimit(limitBp: number, input: DiscountLimitInput): boolean {
  isDiscountLimitBp(limitBp);
  const check = toDiscountLimitCheck(input);

  for (const [index, gross] of check.lineGross.entries()) {
    const lineDiscount = check.lineDiscounts[index] ?? 0;
    if (lineDiscount > maxDiscountFor(gross, limitBp)) {
      return false;
    }
  }
  return check.totalDiscount <= maxDiscountFor(check.subtotal, limitBp);
}

export interface DiscountApprovalOutcome {
  /** True when the actor or an approver may give this discount. */
  readonly allowed: boolean;
  /** True when the actor's own limit is insufficient and an approver is needed. */
  readonly approvalRequired: boolean;
  /** Limit used for the `limit_bp` recorded on the sale; null when not allowed. */
  readonly limitBp: number | null;
}

/**
 * Decides whether an actor may give a discount and whether a supervisor approval
 * is required. `approverLimitsBp` holds the limits of members who may approve.
 * When several approvers qualify, the highest qualifying limit is reported.
 */
export function discountApprovalOutcome(
  actorLimitBp: number,
  approverLimitsBp: readonly number[],
  input: DiscountLimitInput,
): DiscountApprovalOutcome {
  isDiscountLimitBp(actorLimitBp, 'actorLimitBp');
  for (const [index, limit] of approverLimitsBp.entries()) {
    isDiscountLimitBp(limit, `approverLimitsBp[${index}]`);
  }

  if (isWithinDiscountLimit(actorLimitBp, input)) {
    return { allowed: true, approvalRequired: false, limitBp: actorLimitBp };
  }

  let highestQualifying: number | null = null;
  for (const limit of approverLimitsBp) {
    if (
      isWithinDiscountLimit(limit, input) &&
      (highestQualifying === null || limit > highestQualifying)
    ) {
      highestQualifying = limit;
    }
  }

  if (highestQualifying === null) {
    return { allowed: false, approvalRequired: true, limitBp: null };
  }
  return { allowed: true, approvalRequired: true, limitBp: highestQualifying };
}

export type PriceAction = 'RETAIL_INITIAL' | 'RETAIL_UPDATE' | 'WHOLESALE' | 'COST';

/** Permission required for each price or cost action (SECURITY.md §3.1, ADR-43). */
export function pricePermissionFor(action: PriceAction): PermissionCode {
  switch (action) {
    case 'RETAIL_INITIAL':
      return 'product.price.set_initial';
    case 'RETAIL_UPDATE':
      return 'product.price.update';
    case 'WHOLESALE':
      return 'product.price.wholesale';
    case 'COST':
      return 'product.cost.update';
  }
}

export interface PriceSetPermissionInput {
  readonly priceType: 'RETAIL' | 'WHOLESALE';
  /** A price row already exists for this variant, unit, type and branch. */
  readonly hasExistingTargetPrice: boolean;
  /**
   * An organization-level RETAIL price exists for this variant and unit, so a
   * branch price would override it.
   */
  readonly hasBaseRetailPrice: boolean;
}

/**
 * Permission for a `price.set` operation, judged against the server's rows when
 * the operation is applied. A variant unit without a retail price cannot be sold.
 */
export function priceSetPermissionFor(input: PriceSetPermissionInput): PermissionCode {
  if (input.priceType === 'WHOLESALE') {
    return 'product.price.wholesale';
  }
  if (input.hasExistingTargetPrice || input.hasBaseRetailPrice) {
    return 'product.price.update';
  }
  return 'product.price.set_initial';
}

/**
 * True when current balance + additional credit stays within the customer's
 * credit limit. `creditLimit === null` means no limit is set.
 */
export function isWithinCreditLimit(
  currentBalance: number,
  creditLimit: number | null,
  additionalCredit: number,
): boolean {
  assertNonNegativeInteger(currentBalance, 'currentBalance');
  assertNonNegativeInteger(additionalCredit, 'additionalCredit');
  if (creditLimit === null) {
    return true;
  }
  assertNonNegativeInteger(creditLimit, 'creditLimit');
  return sumSafe([currentBalance, additionalCredit], 'balance with credit') <= creditLimit;
}

export interface SalePermissionInput {
  readonly hasDiscount: boolean;
  readonly creditAmount: number;
  readonly creditWithinLimit: boolean;
}

/**
 * Permissions a `sale.complete` operation relies on (SECURITY.md §3.2).
 * Missing permissions on the device require a supervisor PIN; the server applies
 * the fact and flags ACTOR_NOT_PERMITTED.
 */
export function salePermissionRequirements(input: SalePermissionInput): PermissionCode[] {
  assertNonNegativeInteger(input.creditAmount, 'creditAmount');
  const required: PermissionCode[] = ['sale.create'];
  if (input.hasDiscount) {
    required.push('sale.discount');
  }
  if (input.creditAmount > 0) {
    required.push('customer.credit');
    if (!input.creditWithinLimit) {
      required.push('customer.credit.manage');
    }
  }
  return required;
}
