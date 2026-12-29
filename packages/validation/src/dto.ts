/**
 * Wire DTOs for records carried inside sync operation payloads.
 *
 * Shapes follow DATABASE_SCHEMA.md columns in camelCase with the API_SPECIFICATION
 * §1.2 mapping. Context fields supplied by the envelope or the server
 * (organizationId, branchId where it is context, deviceId, opId, createdBy,
 * updatedBy, createdAt, updatedAt, deletedAt, version except as baseVersion,
 * lastSeq and projections such as balance / returnStatus) are deliberately absent.
 *
 * Quantity columns end in `...Milli` (× 1000) and numeric(19,4) cost columns end
 * in `...E4` (× 10000); see ADR-53.
 */
import { z } from 'zod';
import * as enums from './enums.js';
import * as p from './primitives.js';

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

export const receiptSnapshotSchema = z
  .object({
    shopName: p.nameText,
    cashier: p.nameText,
    address: p.optionalText,
    phone: p.optionalText,
    headerText: z.string().max(500).nullable().optional(),
    footerText: z.string().max(500).nullable().optional(),
    language: enums.receiptLanguageSchema.optional(),
  })
  .strict();

export const saleSchema = z
  .object({
    id: p.uuid,
    receiptNumber: p.shortText,
    businessDate: p.businessDate,
    customerId: p.optionalUuid,
    cashSessionId: p.optionalUuid,
    priceType: enums.priceTypeSchema,
    currencyCode: p.currencyCode,
    currencyExponent: p.currencyExponent,
    creditApprovedBy: p.optionalUuid,
    subtotal: p.money,
    lineDiscountTotal: p.money,
    orderDiscountTotal: p.money,
    taxTotal: p.money,
    taxAdded: p.money,
    roundingAmount: p.minorUnits,
    total: p.money,
    paidTotal: p.money,
    creditAmount: p.money,
    receiptSnapshot: receiptSnapshotSchema,
    note: p.optionalText,
  })
  .strict();

export const saleItemSchema = z
  .object({
    id: p.uuid,
    saleId: p.uuid,
    lineNo: p.positiveCounter,
    variantId: p.uuid,
    productUnitId: p.uuid,
    productName: p.nameText,
    variantName: p.nameText,
    sku: p.optionalShortText,
    barcode: p.optionalShortText,
    unitName: p.nameText,
    unitFactorMilli: p.factorMilli,
    qtyMilli: p.positiveQtyMilli,
    unitPrice: p.money,
    unitCostE4: z.number().int().safe().nonnegative().nullable().optional(),
    grossAmount: p.money,
    discountAmount: p.money,
    orderDiscountShare: p.money,
    taxRateBp: p.rateBp,
    taxInclusive: z.boolean(),
    taxAmount: p.money,
    netTotal: p.money,
  })
  .strict();

export const saleDiscountSchema = z
  .object({
    id: p.uuid,
    saleId: p.uuid,
    /** Present for a line discount; null/absent for an order discount. */
    saleItemId: p.optionalUuid,
    kind: enums.discountKindSchema,
    /** AMOUNT: minor units. PERCENT: basis points (0..10000). */
    value: p.minorUnits.nonnegative(),
    amount: p.money,
    /** Discount limit applied by the device, in basis points. */
    limitBp: p.percentBp,
    reason: p.optionalText,
    approvedBy: p.optionalUuid,
  })
  .strict()
  .superRefine((discount, ctx) => {
    if (discount.kind === 'PERCENT' && discount.value > 10_000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'PERCENT discount value must be basis points 0..10000',
      });
    }
  });

export const salePaymentSchema = z
  .object({
    id: p.uuid,
    saleId: p.uuid,
    method: enums.paymentMethodSchema,
    amount: p.money.positive(),
    tendered: p.money.nullable().optional(),
    changeGiven: p.money.nullable().optional(),
    verificationStatus: enums.verificationStatusSchema,
    reference: p.optionalShortText,
  })
  .strict();

export const saleMovementRefSchema = z
  .object({
    saleItemId: p.uuid,
    movementId: p.uuid,
  })
  .strict();

export const saleReturnSchema = z
  .object({
    id: p.uuid,
    originalSaleId: p.uuid,
    returnNumber: p.shortText,
    /**
     * Reason codes are not enumerated in the documentation yet; `VOID` is the
     * full-void reason (PRODUCT_REQUIREMENTS FR-POS-08). Kept as bounded text.
     */
    reasonCode: p.shortText,
    note: p.optionalText,
    /** Sum of item refund amounts before the sale rounding amount. */
    total: p.money,
    creditReduction: p.money,
    refundTotal: p.money,
    cashSessionId: p.optionalUuid,
    approvedBy: p.optionalUuid,
  })
  .strict();

const saleReturnItemBaseSchema = z
  .object({
    id: p.uuid,
    saleReturnId: p.uuid,
    saleItemId: p.uuid,
    qtyMilli: p.positiveQtyMilli,
    amount: p.money,
    taxAmount: p.money,
    restock: z.boolean(),
  })
  .strict();

export const saleReturnItemSchema = saleReturnItemBaseSchema
  .extend({ movementId: p.optionalUuid })
  .strict();

const refundBaseSchema = z
  .object({
    id: p.uuid,
    saleReturnId: p.uuid,
    method: enums.paymentMethodSchema,
    amount: p.money,
    verificationStatus: enums.verificationStatusSchema,
    reference: p.optionalShortText,
    cashSessionId: p.optionalUuid,
  })
  .strict();

export const refundSchema = refundBaseSchema.extend({ cashMovementId: p.optionalUuid }).strict();

// ---------------------------------------------------------------------------
// Customers and suppliers
// ---------------------------------------------------------------------------

export const customerSchema = z
  .object({
    id: p.uuid,
    name: p.nameText,
    phone: p.optionalPhone,
    note: p.optionalText,
    creditLimit: p.money.nullable().optional(),
  })
  .strict();

export const customerAddressSchema = z
  .object({
    id: p.uuid,
    customerId: p.uuid,
    label: p.optionalShortText,
    address: p.nonEmptyText,
  })
  .strict();

export const supplierSchema = z
  .object({
    id: p.uuid,
    name: p.nameText,
    phone: p.optionalPhone,
    note: p.optionalText,
  })
  .strict();

export const customerPaymentSchema = z
  .object({
    id: p.uuid,
    customerId: p.uuid,
    method: enums.paymentMethodSchema,
    amount: p.money.positive(),
    verificationStatus: enums.verificationStatusSchema,
    reference: p.optionalShortText,
    cashSessionId: p.optionalUuid,
    note: p.optionalText,
  })
  .strict();

export const supplierPaymentSchema = z
  .object({
    id: p.uuid,
    supplierId: p.uuid,
    method: enums.paymentMethodSchema,
    amount: p.money.positive(),
    reference: p.optionalShortText,
    cashSessionId: p.optionalUuid,
    note: p.optionalText,
  })
  .strict();

/** Payload `entry` for customer.adjustBalance (SYNC_ENGINE §1.2). */
export const customerAdjustmentEntrySchema = z
  .object({
    id: p.uuid,
    customerId: p.uuid,
    type: enums.adjustmentEntryTypeSchema,
    /** Signed: positive increases what the customer owes. */
    amount: p.nonzeroMinorUnits,
    reason: p.nonEmptyText,
    occurredAt: p.instant,
    businessDate: p.businessDate,
  })
  .strict();

/** Payload `entry` for supplier.adjustBalance. Positive increases what we owe. */
export const supplierAdjustmentEntrySchema = z
  .object({
    id: p.uuid,
    supplierId: p.uuid,
    type: enums.adjustmentEntryTypeSchema,
    amount: p.nonzeroMinorUnits,
    reason: p.nonEmptyText,
    occurredAt: p.instant,
    businessDate: p.businessDate,
  })
  .strict();

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export const categorySchema = z
  .object({
    id: p.uuid,
    name: p.nameText,
    nameAlt: p.optionalName,
    parentId: p.optionalUuid,
    sortOrder: z.number().int().safe(),
  })
  .strict();

export const expenseCategorySchema = z
  .object({
    id: p.uuid,
    name: p.nameText,
    nameAlt: p.optionalName,
    isActive: z.boolean(),
  })
  .strict();

export const productSchema = z
  .object({
    id: p.uuid,
    categoryId: p.optionalUuid,
    name: p.nameText,
    nameAlt: p.optionalName,
    description: p.optionalText,
    taxRateId: p.optionalUuid,
    trackStock: z.boolean(),
    isActive: z.boolean(),
  })
  .strict();

export const productVariantSchema = z
  .object({
    id: p.uuid,
    productId: p.uuid,
    name: p.nameText,
    sku: p.optionalShortText,
    baseUnitId: p.uuid,
    standardCost: p.money.nullable().optional(),
    lowStockThresholdMilli: p.nonNegativeQtyMilli.nullable().optional(),
    isDefault: z.boolean(),
    isActive: z.boolean(),
  })
  .strict();

export const productUnitSchema = z
  .object({
    id: p.uuid,
    variantId: p.uuid,
    unitId: p.uuid,
    factorMilli: p.factorMilli,
    isBase: z.boolean(),
  })
  .strict();

export const productBarcodeSchema = z
  .object({
    id: p.uuid,
    variantId: p.uuid,
    productUnitId: p.optionalUuid,
    code: p.shortText,
  })
  .strict();

export const productPriceSchema = z
  .object({
    id: p.uuid,
    variantId: p.uuid,
    productUnitId: p.uuid,
    priceType: enums.priceTypeSchema,
    branchId: p.optionalUuid,
    amount: p.money,
  })
  .strict();

function withExactlyOneBaseUnit<T extends { units: { isBase: boolean }[] }>(
  value: T,
  ctx: z.RefinementCtx,
): void {
  const baseUnits = value.units.filter((unit) => unit.isBase).length;
  if (baseUnits !== 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['units'],
      message: 'A variant must have exactly one base unit',
    });
  }
}

export const variantWithChildrenSchema = productVariantSchema
  .extend({
    units: p.nonEmptyArray(productUnitSchema, 1_000),
    barcodes: z.array(productBarcodeSchema),
    prices: z.array(productPriceSchema),
  })
  .strict()
  .superRefine(withExactlyOneBaseUnit);

export const variantCreatePayloadShape = {
  variant: productVariantSchema,
  units: p.nonEmptyArray(productUnitSchema, 1_000),
  barcodes: z.array(productBarcodeSchema),
  prices: z.array(productPriceSchema),
};

export const variantCreatePayloadSchema = z
  .object(variantCreatePayloadShape)
  .strict()
  .superRefine(withExactlyOneBaseUnit);

export const barcodeAddPayloadSchema = z.object({ barcode: productBarcodeSchema }).strict();

export const priceSetPayloadSchema = z
  .object({
    variantId: p.uuid,
    productUnitId: p.uuid,
    priceType: enums.priceTypeSchema,
    branchId: p.uuid.nullable(),
    /** Amount the device saw, or null when no price existed for this key. */
    baseAmount: p.money.nullable(),
    amount: p.money,
  })
  .strict();

// ---------------------------------------------------------------------------
// Inventory adjustments
// ---------------------------------------------------------------------------

export const stockAdjustmentSchema = z
  .object({
    id: p.uuid,
    reasonCode: enums.stockAdjustmentReasonCodeSchema,
    note: p.optionalText,
  })
  .strict();

export const stockAdjustmentItemSchema = z
  .object({
    id: p.uuid,
    stockAdjustmentId: p.uuid,
    variantId: p.uuid,
    /** Signed change in base units. */
    quantityDeltaMilli: p.qtyMilli,
    expectedQuantityMilli: p.qtyMilli,
    countedQuantityMilli: p.qtyMilli,
    movementId: p.uuid,
  })
  .strict();

// ---------------------------------------------------------------------------
// Purchasing
// ---------------------------------------------------------------------------

export const purchaseSchema = z
  .object({
    id: p.uuid,
    supplierId: p.uuid,
    purchaseNumber: p.shortText,
    status: enums.purchaseStatusSchema,
    orderedAt: p.instant.nullable().optional(),
    total: p.money,
    note: p.optionalText,
  })
  .strict();

export const purchaseItemSchema = z
  .object({
    id: p.uuid,
    purchaseId: p.uuid,
    variantId: p.uuid,
    productUnitId: p.uuid,
    unitFactorMilli: p.factorMilli,
    orderedQuantityMilli: p.positiveQtyMilli,
    receivedQuantityMilli: p.nonNegativeQtyMilli,
    unitCost: p.money,
    lineTotal: p.money,
  })
  .strict();

export const purchaseReceiptSchema = z
  .object({
    id: p.uuid,
    purchaseId: p.uuid,
    note: p.optionalText,
  })
  .strict();

export const purchaseReceiptItemSchema = z
  .object({
    id: p.uuid,
    purchaseReceiptId: p.uuid,
    purchaseItemId: p.uuid,
    qtyMilli: p.positiveQtyMilli,
    unitCost: p.money,
    movementId: p.uuid,
  })
  .strict();

export const purchasePaymentSchema = z
  .object({
    id: p.uuid,
    purchaseId: p.uuid,
    method: enums.paymentMethodSchema,
    amount: p.money.positive(),
    reference: p.optionalShortText,
    cashSessionId: p.optionalUuid,
  })
  .strict();

// ---------------------------------------------------------------------------
// Expenses and cash
// ---------------------------------------------------------------------------

export const expenseSchema = z
  .object({
    id: p.uuid,
    categoryId: p.uuid,
    amount: p.money.positive(),
    method: enums.paymentMethodSchema,
    note: p.optionalText,
    cashSessionId: p.optionalUuid,
  })
  .strict();

export const expenseVoidPayloadSchema = z
  .object({
    expenseId: p.uuid,
    reason: p.nonEmptyText,
    reversalCashMovementId: p.optionalUuid,
  })
  .strict();

export const cashSessionOpenPayloadSchema = z
  .object({
    session: z
      .object({
        id: p.uuid,
        openingFloat: p.money,
      })
      .strict(),
    cashMovementId: p.uuid,
  })
  .strict();

export const cashSessionClosePayloadSchema = z
  .object({
    sessionId: p.uuid,
    countedAmount: p.money,
    expectedAmount: p.money,
    /** countedAmount − expectedAmount. */
    difference: p.minorUnits,
    note: p.optionalText,
  })
  .strict();

export const cashMovementRecordPayloadSchema = z
  .object({
    movement: z
      .object({
        id: p.uuid,
        cashSessionId: p.uuid,
        type: enums.manualCashMovementTypeSchema,
        amount: p.money.positive(),
        note: p.text.nullable(),
      })
      .strict(),
  })
  .strict();
