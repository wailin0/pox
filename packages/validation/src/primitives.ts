/**
 * Shared primitive schemas for wire DTOs and operation payloads.
 * Conventions: SYSTEM_ARCHITECTURE.md §6, API_SPECIFICATION.md §1.
 */
import { z } from 'zod';

/** UUID (v7 for generated ids, v5 for deterministic catalog ids). */
export const uuid = z.string().uuid();

/** UTC ISO 8601 instant, e.g. 2026-12-29T04:12:09.114Z. */
export const instant = z.string().datetime({ offset: false });

/** Business date in the branch time zone, YYYY-MM-DD. */
export const businessDate = z.string().date();

/** Integer minor units (MMK exponent 0). May be negative for signed columns. */
export const minorUnits = z.number().int().safe();

/** Non-negative integer minor units. */
export const money = minorUnits.nonnegative();

/** Signed quantity in thousandths of a base or sellable unit. */
export const qtyMilli = z.number().int().safe();

/** Non-negative quantity in thousandths. */
export const nonNegativeQtyMilli = qtyMilli.nonnegative();

/** Positive quantity in thousandths. */
export const positiveQtyMilli = qtyMilli.positive();

/** Cost in ten-thousandths of a minor unit (numeric(19,4) on the wire). */
export const costE4 = z.number().int().safe().nonnegative();

/** Unit conversion factor in thousandths (factor > 0). */
export const factorMilli = z.number().int().safe().positive();

/** Basis points, 0..10000 (10000 = 100%). */
export const rateBp = z.number().int().safe().min(0);
export const percentBp = rateBp.max(10_000);

/** Small non-negative integer counters such as lineNo, sortOrder, version. */
export const counter = z.number().int().safe().nonnegative();
export const positiveCounter = z.number().int().safe().positive();

export const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'Expected ISO 4217 currency code');
export const currencyExponent = z.number().int().min(0).max(4);

/** E.164 phone number, e.g. +95912345678 (I18N_GUIDELINES §4). */
export const phoneNumber = z.string().regex(/^\+[1-9]\d{6,14}$/, 'Phone must be E.164');

/**
 * Common text bounds. These are validation limits, not database constraints:
 * the database must never reject a legitimate offline record with a CHECK.
 */
export const NAME_MAX = 500;
export const TEXT_MAX = 5_000;
export const SHORT_TEXT_MAX = 200;
export const REFERENCE_MAX = 200;

// Wire schemas do not trim or otherwise transform values: what the device froze
// must be what the server stores. Trimming belongs to form input handling.
export const nameText = z.string().min(1).max(NAME_MAX);
export const text = z.string().max(TEXT_MAX);
export const nonEmptyText = z.string().min(1).max(TEXT_MAX);
export const shortText = z.string().min(1).max(SHORT_TEXT_MAX);
export const optionalName = nameText.nullable().optional();
export const optionalText = text.nullable().optional();
export const optionalShortText = shortText.nullable().optional();
export const optionalUuid = uuid.nullable().optional();
export const optionalPhone = phoneNumber.nullable().optional();
export const optionalNow = instant.nullable().optional();

/** Non-empty array with at most `max` items. */
export function nonEmptyArray<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.array(item).min(1).max(max);
}

/** Array with at most `max` items (may be empty). */
export function boundedArray<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.array(item).max(max);
}

/** Limits from SYNC_ENGINE.md §11 (ADR-46). */
export const SYNC_LIMITS = {
  pushBatchOperations: 100,
  pushBatchBytes: 512 * 1024,
  singleOperationBytes: 1024 * 1024,
  saleOrPurchaseOrAdjustmentLines: 500,
  pullPageChanges: 500,
  maxProductImages: 5,
} as const;

/** At most 500 lines for a sale, purchase or stock adjustment. */
export function factLines<T extends z.ZodTypeAny>(item: T) {
  return nonEmptyArray(item, SYNC_LIMITS.saleOrPurchaseOrAdjustmentLines);
}

/** Signed amount that is not zero, used for ledger entries. */
export const nonzeroMinorUnits = minorUnits.refine((value) => value !== 0, {
  message: 'Amount must not be zero',
});
