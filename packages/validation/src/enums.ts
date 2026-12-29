/**
 * Shared enumerations. Values match DATABASE_SCHEMA.md CHECKs and the conflict
 * codes in AGENTS.md / CONFLICT_RESOLUTION.md.
 */
import { z } from 'zod';

export const PAYMENT_METHODS = [
  'CASH',
  'KBZPAY',
  'WAVEPAY',
  'BANK_TRANSFER',
  'CARD',
  'OTHER',
] as const;
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

export const SUBSCRIPTION_PAYMENT_METHODS = ['KBZPAY', 'WAVEPAY', 'BANK_TRANSFER'] as const;
export const subscriptionPaymentMethodSchema = z.enum(SUBSCRIPTION_PAYMENT_METHODS);

export const VERIFICATION_STATUSES = [
  'NOT_REQUIRED',
  'UNVERIFIED',
  'CASHIER_CONFIRMED',
  'GATEWAY_VERIFIED',
] as const;
export const verificationStatusSchema = z.enum(VERIFICATION_STATUSES);
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;

export const PRICE_TYPES = ['RETAIL', 'WHOLESALE'] as const;
export const priceTypeSchema = z.enum(PRICE_TYPES);
export type PriceType = z.infer<typeof priceTypeSchema>;

export const DISCOUNT_KINDS = ['AMOUNT', 'PERCENT'] as const;
export const discountKindSchema = z.enum(DISCOUNT_KINDS);
export type DiscountKind = z.infer<typeof discountKindSchema>;

export const SALE_RETURN_STATUSES = ['NONE', 'PARTIAL', 'FULL'] as const;
export const saleReturnStatusSchema = z.enum(SALE_RETURN_STATUSES);

export const CUSTOMER_TRANSACTION_TYPES = [
  'SALE_CREDIT',
  'PAYMENT',
  'RETURN_CREDIT',
  'ADJUSTMENT',
  'OPENING',
] as const;
export const customerTransactionTypeSchema = z.enum(CUSTOMER_TRANSACTION_TYPES);

export const SUPPLIER_TRANSACTION_TYPES = ['PURCHASE', 'PAYMENT', 'ADJUSTMENT', 'OPENING'] as const;
export const supplierTransactionTypeSchema = z.enum(SUPPLIER_TRANSACTION_TYPES);

export const ADJUSTMENT_ENTRY_TYPES = ['OPENING', 'ADJUSTMENT'] as const;
export const adjustmentEntryTypeSchema = z.enum(ADJUSTMENT_ENTRY_TYPES);

export const INVENTORY_MOVEMENT_TYPES = [
  'OPENING',
  'SALE',
  'SALE_RETURN',
  'PURCHASE_RECEIPT',
  'ADJUSTMENT',
  'DAMAGE',
  'EXPIRY',
  'STOCKTAKE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
] as const;
export const inventoryMovementTypeSchema = z.enum(INVENTORY_MOVEMENT_TYPES);

export const STOCK_ADJUSTMENT_REASON_CODES = [
  'OPENING',
  'STOCKTAKE',
  'DAMAGE',
  'EXPIRY',
  'CORRECTION',
] as const;
export const stockAdjustmentReasonCodeSchema = z.enum(STOCK_ADJUSTMENT_REASON_CODES);
export type StockAdjustmentReasonCode = z.infer<typeof stockAdjustmentReasonCodeSchema>;

export const PURCHASE_STATUSES = [
  'DRAFT',
  'ORDERED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CANCELLED',
] as const;
export const purchaseStatusSchema = z.enum(PURCHASE_STATUSES);
export type PurchaseStatus = z.infer<typeof purchaseStatusSchema>;

export const STOCK_TRANSFER_STATUSES = ['DRAFT', 'SENT', 'RECEIVED', 'CANCELLED'] as const;

export const CASH_SESSION_STATUSES = ['OPEN', 'CLOSED'] as const;
export const cashSessionStatusSchema = z.enum(CASH_SESSION_STATUSES);

export const CASH_MOVEMENT_TYPES = [
  'OPENING',
  'SALE',
  'REFUND',
  'CASH_IN',
  'CASH_OUT',
  'CUSTOMER_PAYMENT',
  'SUPPLIER_PAYMENT',
  'PURCHASE_PAYMENT',
  'EXPENSE',
] as const;
export const cashMovementTypeSchema = z.enum(CASH_MOVEMENT_TYPES);

/** Cash movements a user records directly (`cashMovement.record`). */
export const MANUAL_CASH_MOVEMENT_TYPES = ['CASH_IN', 'CASH_OUT'] as const;
export const manualCashMovementTypeSchema = z.enum(MANUAL_CASH_MOVEMENT_TYPES);

export const SETTING_SCOPES = ['ORGANIZATION', 'BRANCH'] as const;
export const settingScopeSchema = z.enum(SETTING_SCOPES);

export const RECEIPT_LANGUAGES = ['en', 'my'] as const;
export const receiptLanguageSchema = z.enum(RECEIPT_LANGUAGES);

export const CONFLICT_TYPES = [
  'FIELD_CLASH',
  'NEGATIVE_STOCK',
  'STOCKTAKE_OVERLAP',
  'OVER_RETURN',
  'OVER_RECEIPT',
  'CREDIT_LIMIT_EXCEEDED',
  'ACTOR_NOT_PERMITTED',
  'CLOCK_SKEW',
  'TOTAL_MISMATCH',
  'DUPLICATE_BARCODE',
  'DUPLICATE_SKU',
  'POSSIBLE_DUPLICATE',
  'LATE_CASH_MOVEMENT',
  'DISCOUNT_LIMIT_EXCEEDED',
  'ENTITLEMENT_EXCEEDED',
] as const;
export const conflictTypeSchema = z.enum(CONFLICT_TYPES);
export type ConflictType = z.infer<typeof conflictTypeSchema>;

export const CONFLICT_SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export const conflictSeveritySchema = z.enum(CONFLICT_SEVERITIES);

export const CONFLICT_STATUSES = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;
export const conflictStatusSchema = z.enum(CONFLICT_STATUSES);

export const CONFLICT_RESOLUTIONS = [
  'KEEP_SERVER',
  'APPLY_REFUSED',
  'ADJUSTED',
  'DISMISSED',
] as const;
export const conflictResolutionSchema = z.enum(CONFLICT_RESOLUTIONS);

export const SYNC_RESULT_STATUSES = [
  'APPLIED',
  'APPLIED_WITH_CONFLICT',
  'DUPLICATE',
  'BLOCKED',
  'RETRY',
  'NOT_PROCESSED',
  'REJECTED',
] as const;
export const syncResultStatusSchema = z.enum(SYNC_RESULT_STATUSES);

export const OUTBOX_STATUSES = [
  'PENDING',
  'IN_FLIGHT',
  'ACKED',
  'BLOCKED',
  'REJECTED',
  'QUARANTINED',
] as const;
export const outboxStatusSchema = z.enum(OUTBOX_STATUSES);

export const QUARANTINE_UPLOAD_STATUSES = [
  'QUARANTINED',
  'ALREADY_QUARANTINED',
  'ALREADY_APPLIED',
  'DISCARDED',
  'MISMATCH',
  'INVALID',
] as const;
export const quarantineUploadStatusSchema = z.enum(QUARANTINE_UPLOAD_STATUSES);

export const QUARANTINE_DECISIONS = ['PENDING', 'APPLIED', 'DISCARDED'] as const;
export const quarantineDecisionSchema = z.enum(QUARANTINE_DECISIONS);

export const BOOTSTRAP_STATES = ['NOT_STARTED', 'IN_PROGRESS', 'VERIFYING', 'READY'] as const;
export const bootstrapStateSchema = z.enum(BOOTSTRAP_STATES);

export const DEVICE_STATUSES = ['ACTIVE', 'REVOKED', 'REPLACED'] as const;
export const deviceStatusSchema = z.enum(DEVICE_STATUSES);

export const DEVICE_ACCESS_MODES = ['FULL', 'PUSH_ONLY'] as const;
export const deviceAccessModeSchema = z.enum(DEVICE_ACCESS_MODES);

export const CHALLENGE_PURPOSES = ['TOKEN', 'QUARANTINE'] as const;
export const challengePurposeSchema = z.enum(CHALLENGE_PURPOSES);

export const SUBSCRIPTION_STATUSES = [
  'TRIALING',
  'ACTIVE',
  'GRACE',
  'EXPIRED',
  'CANCELLED',
] as const;
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);

export const SUBSCRIPTION_PAYMENT_STATUSES = ['PENDING_REVIEW', 'APPROVED', 'REJECTED'] as const;
export const subscriptionPaymentStatusSchema = z.enum(SUBSCRIPTION_PAYMENT_STATUSES);

export const MEMBER_STATUSES = ['ACTIVE', 'SUSPENDED', 'REMOVED'] as const;
export const memberStatusSchema = z.enum(MEMBER_STATUSES);

/** Persisted ledger references (ref_type columns are free text with no CHECK). */
export const LEDGER_REF_TYPES = [
  'SALE',
  'SALE_RETURN',
  'REFUND',
  'CUSTOMER_PAYMENT',
  'SUPPLIER_PAYMENT',
  'PURCHASE',
  'PURCHASE_RECEIPT',
  'PURCHASE_PAYMENT',
  'EXPENSE',
  'STOCK_ADJUSTMENT',
  'CASH_MOVEMENT',
  'TRANSFER',
] as const;
export const ledgerRefTypeSchema = z.enum(LEDGER_REF_TYPES);
