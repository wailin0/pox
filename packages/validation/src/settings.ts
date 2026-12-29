/**
 * Closed catalogue of typed setting keys (API_SPECIFICATION §3.1, ADR-39).
 * Unknown keys are rejected; a new key needs a release.
 * Effective value: branch value, else organization value, else default.
 */
import { z } from 'zod';
import * as enums from './enums.js';
import * as p from './primitives.js';

/** Fixed keys (the role discount limits use the dynamic prefix below). */
export const FIXED_SETTING_KEYS = [
  'sales.allowNegativeStock',
  'sales.cashRoundingUnit',
  'sales.taxEnabled',
  'sales.defaultTaxRateId',
  'security.autoLockMinutes',
  'security.offlineWarnDays',
  'security.offlineRestrictDays',
  'receipt.headerText',
  'receipt.footerText',
  'receipt.language',
] as const;

export type FixedSettingKey = (typeof FIXED_SETTING_KEYS)[number];

export const DISCOUNT_LIMIT_KEY_PREFIX = 'sales.discountLimit.';

const fixedSettingValueSchemas = {
  'sales.allowNegativeStock': z.boolean(),
  'sales.cashRoundingUnit': z.number().int().safe().nonnegative(),
  'sales.taxEnabled': z.boolean(),
  'sales.defaultTaxRateId': p.uuid.nullable(),
  'security.autoLockMinutes': z.number().int().safe().min(1).max(60),
  'security.offlineWarnDays': z.number().int().safe().min(1).max(30),
  'security.offlineRestrictDays': z.number().int().safe().min(7).max(90),
  'receipt.headerText': z.string().max(500),
  'receipt.footerText': z.string().max(500),
  'receipt.language': enums.receiptLanguageSchema,
} as const satisfies Record<FixedSettingKey, z.ZodTypeAny>;

export type SettingValueForKey<K extends FixedSettingKey> = z.infer<
  (typeof fixedSettingValueSchemas)[K]
>;

/** Defaults for fixed keys (API_SPECIFICATION §3.1). */
export const SETTING_DEFAULTS = {
  'sales.allowNegativeStock': true,
  'sales.cashRoundingUnit': 0,
  'sales.taxEnabled': false,
  'sales.defaultTaxRateId': null,
  'security.autoLockMinutes': 5,
  'security.offlineWarnDays': 14,
  'security.offlineRestrictDays': 30,
  'receipt.headerText': '',
  'receipt.footerText': '',
  'receipt.language': 'my',
} as const satisfies { [K in FixedSettingKey]: SettingValueForKey<K> };

/** Keys that may be overridden per branch. All other keys are organization-only. */
export const BRANCH_SETTING_KEYS: ReadonlySet<string> = new Set([
  'sales.allowNegativeStock',
  'sales.cashRoundingUnit',
  'security.autoLockMinutes',
  'receipt.headerText',
  'receipt.footerText',
  'receipt.language',
]);

export function isFixedSettingKey(key: string): key is FixedSettingKey {
  return (FIXED_SETTING_KEYS as readonly string[]).includes(key);
}

/** Returns the role id for `sales.discountLimit.{roleId}`, or null. */
export function discountLimitRoleId(key: string): string | null {
  if (!key.startsWith(DISCOUNT_LIMIT_KEY_PREFIX)) {
    return null;
  }
  const roleId = key.slice(DISCOUNT_LIMIT_KEY_PREFIX.length);
  return p.uuid.safeParse(roleId).success ? roleId : null;
}

export function isSettingKey(key: string): boolean {
  return isFixedSettingKey(key) || discountLimitRoleId(key) !== null;
}

/** Schema for a known key, or null for an unknown key. */
export function settingValueSchemaFor(key: string): z.ZodTypeAny | null {
  if (isFixedSettingKey(key)) {
    return fixedSettingValueSchemas[key];
  }
  if (discountLimitRoleId(key) !== null) {
    return p.percentBp;
  }
  return null;
}

/** Validates a value written to a setting key. Throws RangeError on unknown keys. */
export function parseSettingValue(key: string, value: unknown): unknown {
  const schema = settingValueSchemaFor(key);
  if (schema === null) {
    throw new RangeError(`Unknown setting key: ${key}`);
  }
  return schema.parse(value);
}

const requiredUnknown = z.unknown().refine((value) => value !== undefined, {
  message: 'Required',
});

/**
 * Payload of `settings.update`: scope, key, the value the device saw (`base`)
 * and the new value. `base` is null when no value was set for that scope.
 * Branch scope is only valid for branch-overridable keys.
 */
export const settingsUpdatePayloadSchema = z
  .object({
    scope: enums.settingScopeSchema,
    key: z.string().min(1).max(200),
    base: requiredUnknown,
    value: requiredUnknown,
  })
  .strict()
  .superRefine((payload, ctx) => {
    const valueSchema = settingValueSchemaFor(payload.key);
    if (valueSchema === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['key'],
        message: 'UNKNOWN_SETTING',
      });
      return;
    }

    if (payload.scope === 'BRANCH' && !BRANCH_SETTING_KEYS.has(payload.key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scope'],
        message: 'This setting key is organization-wide and cannot be set per branch',
      });
    }

    const valueResult = valueSchema.safeParse(payload.value);
    if (!valueResult.success) {
      for (const issue of valueResult.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['value', ...issue.path],
          message: issue.message,
        });
      }
    }

    if (payload.base !== null) {
      const baseResult = valueSchema.safeParse(payload.base);
      if (!baseResult.success) {
        for (const issue of baseResult.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['base', ...issue.path],
            message: issue.message,
          });
        }
      }
    }
  });
