/**
 * Sync operation envelope and payload schemas (SYNC_ENGINE.md §1 and §1.2).
 *
 * `payloadVersion` is 1 for every operation while the protocol is at version 1.
 * When a payload shape changes, the server adds a new version and an upcaster;
 * an existing schema is never changed in place.
 *
 * `transfer.send` and `transfer.receive` are post-MVP (roadmap Phase 11) and each
 * needs its own design update before coding, so their payload schemas are
 * intentionally not defined yet (ADR-53).
 */
import { z } from 'zod';
import * as dto from './dto.js';
import * as p from './primitives.js';
import { settingsUpdatePayloadSchema } from './settings.js';

/**
 * Generic payload for state operations (`*.update`):
 * `{id, baseVersion, base{}, changes{}}` where base and changes have the same,
 * non-empty set of keys (CONFLICT_RESOLUTION §3).
 */
function statePayload<Shape extends z.ZodRawShape>(shape: Shape) {
  const partial = z.object(shape).partial().strict();
  return z
    .object({
      id: p.uuid,
      baseVersion: p.positiveCounter,
      base: partial,
      changes: partial,
    })
    .strict()
    .superRefine((value, ctx) => {
      const baseKeys = Object.keys(value.base as object).sort();
      const changeKeys = Object.keys(value.changes as object).sort();
      if (changeKeys.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['changes'],
          message: 'At least one changed field is required',
        });
        return;
      }
      if (
        baseKeys.length !== changeKeys.length ||
        baseKeys.some((key, index) => key !== changeKeys[index])
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['base'],
          message: 'base and changes must have the same keys',
        });
      }
    });
}

const deletePayloadSchema = z
  .object({
    id: p.uuid,
    baseVersion: p.positiveCounter,
  })
  .strict();

// Editable field shapes for state operations. Nullable columns accept null in
// both base (what the editor saw) and changes (the new value).

const customerEditableShape = {
  name: p.nameText,
  phone: p.phoneNumber.nullable(),
  note: p.text.nullable(),
  creditLimit: p.money.nullable(),
};

const supplierEditableShape = {
  name: p.nameText,
  phone: p.phoneNumber.nullable(),
  note: p.text.nullable(),
};

const categoryEditableShape = {
  name: p.nameText,
  nameAlt: p.nameText.nullable(),
  parentId: p.uuid.nullable(),
  sortOrder: z.number().int().safe(),
};

const expenseCategoryEditableShape = {
  name: p.nameText,
  nameAlt: p.nameText.nullable(),
  isActive: z.boolean(),
};

const productEditableShape = {
  name: p.nameText,
  nameAlt: p.nameText.nullable(),
  description: p.text.nullable(),
  categoryId: p.uuid.nullable(),
  taxRateId: p.uuid.nullable(),
  trackStock: z.boolean(),
  isActive: z.boolean(),
};

const variantEditableShape = {
  name: p.nameText,
  sku: p.shortText.nullable(),
  baseUnitId: p.uuid,
  standardCost: p.money.nullable(),
  lowStockThresholdMilli: p.nonNegativeQtyMilli.nullable(),
  isDefault: z.boolean(),
  isActive: z.boolean(),
};

/**
 * Purchase header fields plus the full item list as one replaceable field
 * (ADR-53: CONFLICT_RESOLUTION §4 allows field merge while DRAFT/ORDERED but
 * SYNC_ENGINE §1.2 does not describe item-level edits).
 */
const purchaseEditableShape = {
  supplierId: p.uuid,
  purchaseNumber: p.shortText,
  orderedAt: p.instant.nullable(),
  total: p.money,
  note: p.text.nullable(),
  items: z.array(dto.purchaseItemSchema),
};

// ---------------------------------------------------------------------------
// Payload schemas
// ---------------------------------------------------------------------------

export const OPERATION_PAYLOAD_SCHEMAS = {
  'sale.complete': z
    .object({
      sale: dto.saleSchema,
      items: p.factLines(dto.saleItemSchema),
      discounts: p.boundedArray(
        dto.saleDiscountSchema,
        p.SYNC_LIMITS.saleOrPurchaseOrAdjustmentLines,
      ),
      payments: p.boundedArray(
        dto.salePaymentSchema,
        p.SYNC_LIMITS.saleOrPurchaseOrAdjustmentLines,
      ),
      movementIds: p.boundedArray(
        dto.saleMovementRefSchema,
        p.SYNC_LIMITS.saleOrPurchaseOrAdjustmentLines,
      ),
      customerTransactionId: p.optionalUuid,
      cashMovementId: p.optionalUuid,
    })
    .strict(),

  'sale.return': z
    .object({
      return: dto.saleReturnSchema,
      items: p.factLines(dto.saleReturnItemSchema),
      refunds: p.boundedArray(dto.refundSchema, p.SYNC_LIMITS.saleOrPurchaseOrAdjustmentLines),
      customerTransactionId: p.optionalUuid,
      approvedByMemberId: p.optionalUuid,
    })
    .strict(),

  'customer.create': z
    .object({
      customer: dto.customerSchema,
      addresses: z.array(dto.customerAddressSchema).optional(),
    })
    .strict(),
  'customer.update': statePayload(customerEditableShape),
  'customer.delete': deletePayloadSchema,
  'customer.recordPayment': z
    .object({
      payment: dto.customerPaymentSchema,
      ledgerId: p.uuid,
      cashMovementId: p.optionalUuid,
    })
    .strict(),

  'supplier.create': z.object({ supplier: dto.supplierSchema }).strict(),
  'supplier.update': statePayload(supplierEditableShape),
  'supplier.delete': deletePayloadSchema,
  'supplier.recordPayment': z
    .object({
      payment: dto.supplierPaymentSchema,
      ledgerId: p.uuid,
      cashMovementId: p.optionalUuid,
    })
    .strict(),

  'category.create': z.object({ category: dto.categorySchema }).strict(),
  'category.update': statePayload(categoryEditableShape),
  'category.delete': deletePayloadSchema,

  'product.create': z
    .object({
      product: dto.productSchema,
      variants: p.nonEmptyArray(dto.variantWithChildrenSchema, 1_000),
    })
    .strict(),
  'product.update': statePayload(productEditableShape),
  'product.delete': deletePayloadSchema,

  'variant.create': dto.variantCreatePayloadSchema,
  'variant.update': statePayload(variantEditableShape),
  'variant.delete': deletePayloadSchema,

  'barcode.add': dto.barcodeAddPayloadSchema,
  'barcode.remove': deletePayloadSchema,
  'price.set': dto.priceSetPayloadSchema,

  'inventory.adjust': z
    .object({
      adjustment: dto.stockAdjustmentSchema,
      items: p.factLines(dto.stockAdjustmentItemSchema),
    })
    .strict(),

  'purchase.create': z
    .object({
      purchase: dto.purchaseSchema,
      items: p.factLines(dto.purchaseItemSchema),
    })
    .strict(),
  'purchase.update': statePayload(purchaseEditableShape),
  'purchase.cancel': z
    .object({
      id: p.uuid,
      baseVersion: p.positiveCounter,
      reason: p.nonEmptyText.optional(),
    })
    .strict(),
  'purchase.receive': z
    .object({
      receipt: dto.purchaseReceiptSchema,
      items: p.factLines(dto.purchaseReceiptItemSchema),
      supplierLedgerId: p.uuid,
    })
    .strict(),
  'purchase.recordPayment': z
    .object({
      payment: dto.purchasePaymentSchema,
      supplierLedgerId: p.uuid,
      cashMovementId: p.optionalUuid,
    })
    .strict(),

  'expense.record': z
    .object({
      expense: dto.expenseSchema,
      cashMovementId: p.optionalUuid,
    })
    .strict(),
  'expense.void': dto.expenseVoidPayloadSchema,

  'expenseCategory.create': z.object({ category: dto.expenseCategorySchema }).strict(),
  'expenseCategory.update': statePayload(expenseCategoryEditableShape),

  'cashSession.open': dto.cashSessionOpenPayloadSchema,
  'cashSession.close': dto.cashSessionClosePayloadSchema,
  'cashMovement.record': dto.cashMovementRecordPayloadSchema,

  'customer.adjustBalance': z
    .object({
      entry: dto.customerAdjustmentEntrySchema,
      approvedByMemberId: p.optionalUuid,
    })
    .strict(),
  'supplier.adjustBalance': z
    .object({
      entry: dto.supplierAdjustmentEntrySchema,
      approvedByMemberId: p.optionalUuid,
    })
    .strict(),

  'settings.update': settingsUpdatePayloadSchema,

  'audit.record': z
    .object({
      event: p.shortText,
      details: z.record(z.string(), z.unknown()),
    })
    .strict(),
} as const;

export type OperationType = keyof typeof OPERATION_PAYLOAD_SCHEMAS;

/** Operation types with a payload schema in protocol version 1. */
export const OPERATION_TYPES = Object.keys(OPERATION_PAYLOAD_SCHEMAS) as OperationType[];

/** Post-MVP operation types from SYNC_ENGINE §1.1 that are not schema-versioned yet. */
export const DEFERRED_OPERATION_TYPES = ['transfer.send', 'transfer.receive'] as const;

export type OperationPayload<Type extends OperationType> = z.infer<
  (typeof OPERATION_PAYLOAD_SCHEMAS)[Type]
>;

export type SaleCompletePayload = OperationPayload<'sale.complete'>;
export type SaleReturnPayload = OperationPayload<'sale.return'>;
export type CustomerCreatePayload = OperationPayload<'customer.create'>;
export type ProductCreatePayload = OperationPayload<'product.create'>;
export type SettingsUpdatePayload = OperationPayload<'settings.update'>;

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

const envelopeFields = {
  opId: p.uuid,
  deviceSeq: p.positiveCounter,
  payloadVersion: z.literal(1),
  branchId: p.uuid,
  actorMemberId: p.uuid,
  occurredAt: p.instant,
};

function operation<Type extends OperationType, Payload extends z.ZodTypeAny>(
  type: Type,
  payload: Payload,
) {
  return z
    .object({
      ...envelopeFields,
      type: z.literal(type),
      payload,
    })
    .strict();
}

export const operationEnvelopeSchema = z.discriminatedUnion('type', [
  operation('sale.complete', OPERATION_PAYLOAD_SCHEMAS['sale.complete']),
  operation('sale.return', OPERATION_PAYLOAD_SCHEMAS['sale.return']),
  operation('customer.create', OPERATION_PAYLOAD_SCHEMAS['customer.create']),
  operation('customer.update', OPERATION_PAYLOAD_SCHEMAS['customer.update']),
  operation('customer.delete', OPERATION_PAYLOAD_SCHEMAS['customer.delete']),
  operation('customer.recordPayment', OPERATION_PAYLOAD_SCHEMAS['customer.recordPayment']),
  operation('supplier.create', OPERATION_PAYLOAD_SCHEMAS['supplier.create']),
  operation('supplier.update', OPERATION_PAYLOAD_SCHEMAS['supplier.update']),
  operation('supplier.delete', OPERATION_PAYLOAD_SCHEMAS['supplier.delete']),
  operation('supplier.recordPayment', OPERATION_PAYLOAD_SCHEMAS['supplier.recordPayment']),
  operation('category.create', OPERATION_PAYLOAD_SCHEMAS['category.create']),
  operation('category.update', OPERATION_PAYLOAD_SCHEMAS['category.update']),
  operation('category.delete', OPERATION_PAYLOAD_SCHEMAS['category.delete']),
  operation('product.create', OPERATION_PAYLOAD_SCHEMAS['product.create']),
  operation('product.update', OPERATION_PAYLOAD_SCHEMAS['product.update']),
  operation('product.delete', OPERATION_PAYLOAD_SCHEMAS['product.delete']),
  operation('variant.create', OPERATION_PAYLOAD_SCHEMAS['variant.create']),
  operation('variant.update', OPERATION_PAYLOAD_SCHEMAS['variant.update']),
  operation('variant.delete', OPERATION_PAYLOAD_SCHEMAS['variant.delete']),
  operation('barcode.add', OPERATION_PAYLOAD_SCHEMAS['barcode.add']),
  operation('barcode.remove', OPERATION_PAYLOAD_SCHEMAS['barcode.remove']),
  operation('price.set', OPERATION_PAYLOAD_SCHEMAS['price.set']),
  operation('inventory.adjust', OPERATION_PAYLOAD_SCHEMAS['inventory.adjust']),
  operation('purchase.create', OPERATION_PAYLOAD_SCHEMAS['purchase.create']),
  operation('purchase.update', OPERATION_PAYLOAD_SCHEMAS['purchase.update']),
  operation('purchase.cancel', OPERATION_PAYLOAD_SCHEMAS['purchase.cancel']),
  operation('purchase.receive', OPERATION_PAYLOAD_SCHEMAS['purchase.receive']),
  operation('purchase.recordPayment', OPERATION_PAYLOAD_SCHEMAS['purchase.recordPayment']),
  operation('expense.record', OPERATION_PAYLOAD_SCHEMAS['expense.record']),
  operation('expense.void', OPERATION_PAYLOAD_SCHEMAS['expense.void']),
  operation('expenseCategory.create', OPERATION_PAYLOAD_SCHEMAS['expenseCategory.create']),
  operation('expenseCategory.update', OPERATION_PAYLOAD_SCHEMAS['expenseCategory.update']),
  operation('cashSession.open', OPERATION_PAYLOAD_SCHEMAS['cashSession.open']),
  operation('cashSession.close', OPERATION_PAYLOAD_SCHEMAS['cashSession.close']),
  operation('cashMovement.record', OPERATION_PAYLOAD_SCHEMAS['cashMovement.record']),
  operation('customer.adjustBalance', OPERATION_PAYLOAD_SCHEMAS['customer.adjustBalance']),
  operation('supplier.adjustBalance', OPERATION_PAYLOAD_SCHEMAS['supplier.adjustBalance']),
  operation('settings.update', OPERATION_PAYLOAD_SCHEMAS['settings.update']),
  operation('audit.record', OPERATION_PAYLOAD_SCHEMAS['audit.record']),
]);

export type OperationEnvelope = z.infer<typeof operationEnvelopeSchema>;

/** POST /v1/sync/push body (API_SPECIFICATION §9). */
export const pushRequestSchema = z
  .object({
    batchId: p.uuid,
    syncEpoch: p.uuid,
    operations: z.array(operationEnvelopeSchema).min(1).max(p.SYNC_LIMITS.pushBatchOperations),
  })
  .strict();

export type PushRequest = z.infer<typeof pushRequestSchema>;
