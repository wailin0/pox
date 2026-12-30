import { z } from 'zod';
import { PERMISSION_CODES } from '@pos/domain';
import { isTrivialPin } from './crypto.js';
import { isValidP256PublicJwk } from '../auth/device-crypto.js';

const requiredUnknown = z.unknown().refine((value) => value !== undefined, { message: 'Required' });

export const uuid = z.string().uuid();
export const optionalUuid = uuid.nullable().optional();
export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const phoneSchema = z.string().regex(/^\+[1-9]\d{6,14}$/, 'Phone must be E.164');
export const optionalPhoneSchema = phoneSchema.nullable().optional();
const text = (min: number, max: number) => z.string().min(min).max(max);
const optionalText = (max: number) => z.string().max(max).nullable().optional();
const versionSchema = z.number().int().safe().positive();

export const pinSchema = z
  .string()
  .regex(/^\d{6}$/, 'PIN must be 6 digits')
  .refine((pin) => !isTrivialPin(pin), 'PIN is too easy to guess');
export const passwordSchema = z.string().min(10).max(200);

export const emailOrPhoneSchema = z.union([emailSchema, phoneSchema]);

export const registerSchema = z
  .object({
    name: text(1, 200),
    email: emailSchema,
    phone: phoneSchema.optional(),
    password: passwordSchema,
    organizationName: text(1, 200),
    branchName: text(1, 200),
    branchCode: z
      .string()
      .regex(/^[A-Z0-9]{2,6}$/, 'Branch code must be 2-6 uppercase letters or digits'),
    pin: pinSchema,
  })
  .strict();

export const loginSchema = z
  .object({
    identifier: text(1, 320),
    password: z.string().min(1).max(200),
  })
  .strict();

export const platformLoginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(200),
    totp: z.string().regex(/^\d{6}$/, 'TOTP must be 6 digits'),
  })
  .strict();

export const forgotPasswordSchema = z.object({ identifier: text(1, 320) }).strict();

export const resetPasswordSchema = z
  .object({
    token: text(20, 200),
    password: passwordSchema,
  })
  .strict();

export const invitationAcceptSchema = z
  .object({
    token: text(20, 200),
    name: text(1, 200),
    password: passwordSchema,
    pin: pinSchema,
  })
  .strict();

export const organizationPatchSchema = z
  .object({
    version: versionSchema,
    name: text(1, 200).optional(),
    defaultLocale: z
      .string()
      .regex(/^[a-z]{2}(-[A-Za-z]{2,4})?$/)
      .optional(),
  })
  .strict();

export const branchCreateSchema = z
  .object({
    name: text(1, 200),
    code: z
      .string()
      .regex(/^[A-Z0-9]{2,6}$/, 'Branch code must be 2-6 uppercase letters or digits'),
    address: optionalText(500),
    phone: optionalPhoneSchema,
    timeZone: text(1, 64),
  })
  .strict();

export const branchPatchSchema = z
  .object({
    version: versionSchema,
    name: text(1, 200).optional(),
    address: optionalText(500),
    phone: optionalPhoneSchema,
    timeZone: text(1, 64).optional(),
  })
  .strict();

export const staffCreateSchema = z
  .object({
    displayName: text(1, 200),
    roleId: uuid,
    branchId: optionalUuid,
    pin: pinSchema,
  })
  .strict();

export const roleAssignmentSchema = z
  .object({
    roleId: uuid,
    branchId: optionalUuid,
  })
  .strict();

export const staffPatchSchema = z
  .object({
    version: versionSchema,
    displayName: text(1, 200).optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    roles: z.array(roleAssignmentSchema).max(50).optional(),
  })
  .strict();

export const staffPinSchema = z.object({ pin: pinSchema }).strict();

export const invitationCreateSchema = z
  .object({
    emailOrPhone: emailOrPhoneSchema,
    roleId: uuid,
    branchId: optionalUuid,
  })
  .strict();

export const roleCreateSchema = z
  .object({
    name: text(1, 100),
    permissions: z.array(z.enum(PERMISSION_CODES)).max(100),
  })
  .strict();

export const rolePatchSchema = z
  .object({
    version: versionSchema,
    name: text(1, 100).optional(),
    permissions: z.array(z.enum(PERMISSION_CODES)).max(100).optional(),
  })
  .strict();

export const settingPutSchema = z
  .object({
    version: versionSchema.optional(),
    value: requiredUnknown,
  })
  .strict();

export const taxRateCreateSchema = z
  .object({
    name: text(1, 100),
    rateBp: z.number().int().safe().min(0).max(10_000),
    isInclusive: z.boolean(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const taxRatePatchSchema = z
  .object({
    version: versionSchema,
    name: text(1, 100).optional(),
    rateBp: z.number().int().safe().min(0).max(10_000).optional(),
    isInclusive: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const unitCreateSchema = z
  .object({
    code: text(1, 20),
    nameEn: text(1, 100),
    nameMy: optionalText(100),
    allowsFraction: z.boolean(),
  })
  .strict();

export const unitPatchSchema = z
  .object({
    version: versionSchema,
    code: text(1, 20).optional(),
    nameEn: text(1, 100).optional(),
    nameMy: optionalText(100),
    allowsFraction: z.boolean().optional(),
  })
  .strict();

export const publicKeySchema = z.unknown().refine(isValidP256PublicJwk, {
  message: 'publicKey must be a P-256 public JWK',
});

export const deviceCreateSchema = z
  .object({
    installationId: uuid,
    branchId: uuid,
    name: text(1, 100),
    platform: text(1, 50),
    appVersion: text(1, 50),
    publicKey: publicKeySchema,
    replacesDeviceId: uuid.optional(),
  })
  .strict();

export const devicePatchSchema = z.object({ name: text(1, 100) }).strict();

export const deviceReasonSchema = z.object({ reason: text(1, 500) }).strict();

export const deviceReplaceSchema = z.object({ newDeviceId: uuid }).strict();

export const heartbeatSchema = z
  .object({
    appVersion: text(1, 50),
    pendingCount: z.number().int().safe().nonnegative(),
    rejectedCount: z.number().int().safe().nonnegative(),
    storage: z
      .object({
        usage: z.number().int().safe().nonnegative(),
        quota: z.number().int().safe().nonnegative(),
      })
      .strict(),
    deviceTime: z.string().datetime({ offset: true }),
  })
  .strict();

export const deviceChallengeSchema = z
  .object({
    deviceId: uuid,
    purpose: z.enum(['TOKEN', 'QUARANTINE']),
  })
  .strict();

export const deviceTokenSchema = z
  .object({
    deviceId: uuid,
    nonce: text(20, 200),
    signature: text(20, 200),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type OrganizationPatchInput = z.infer<typeof organizationPatchSchema>;
export type BranchCreateInput = z.infer<typeof branchCreateSchema>;
export type BranchPatchInput = z.infer<typeof branchPatchSchema>;
export type StaffCreateInput = z.infer<typeof staffCreateSchema>;
export type StaffPatchInput = z.infer<typeof staffPatchSchema>;
export type InvitationCreateInput = z.infer<typeof invitationCreateSchema>;
export type RoleCreateInput = z.infer<typeof roleCreateSchema>;
export type RolePatchInput = z.infer<typeof rolePatchSchema>;
export type TaxRateCreateInput = z.infer<typeof taxRateCreateSchema>;
export type TaxRatePatchInput = z.infer<typeof taxRatePatchSchema>;
export type UnitCreateInput = z.infer<typeof unitCreateSchema>;
export type UnitPatchInput = z.infer<typeof unitPatchSchema>;
export type DeviceCreateInput = z.infer<typeof deviceCreateSchema>;
export type HeartbeatInput = z.infer<typeof heartbeatSchema>;
