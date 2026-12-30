import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  BRANCH_SETTING_KEYS,
  FIXED_SETTING_KEYS,
  SETTING_DEFAULTS,
  discountLimitRoleId,
  isFixedSettingKey,
  settingValueSchemaFor,
  type FixedSettingKey,
} from '@pos/validation';
import { DEFAULT_DISCOUNT_LIMIT_BP, defaultDiscountLimitForRole } from '@pos/domain';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, conflict, notFound, validationFailed } from '../common/errors.js';
import { serializeSetting } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import { assertBranchAllowed } from '../common/access.js';
import type { AuthContext } from '../auth/auth.types.js';

export interface SettingPutInput {
  readonly version?: number | undefined;
  readonly value: unknown;
}

function isOrganizationWideKey(key: string): boolean {
  return isFixedSettingKey(key) && !BRANCH_SETTING_KEYS.has(key);
}

function knownKeyOrThrow(key: string): void {
  if (settingValueSchemaFor(key) === null) {
    throw new ApiError(422, 'UNKNOWN_SETTING', 'Unknown setting key');
  }
}

function validateValue(key: string, value: unknown): unknown {
  const schema = settingValueSchemaFor(key);
  if (schema === null) throw new ApiError(422, 'UNKNOWN_SETTING', 'Unknown setting key');
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw validationFailed(
      parsed.error.issues.map((issue) => ({
        path: ['value', ...issue.path.map(String)].join('.'),
        code: issue.code,
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

@Injectable()
export class SettingsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async listOrganization(auth: AuthContext) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const orgRows = await tx.organizationSetting.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
      });
      const byKey = new Map(orgRows.map((row) => [row.key, row]));
      const items: Array<ReturnType<typeof serializeSetting>> = [];
      for (const key of FIXED_SETTING_KEYS) {
        const row = byKey.get(key) ?? null;
        const value = row ? row.value : SETTING_DEFAULTS[key as FixedSettingKey];
        items.push(serializeSetting(row, key, value, 'ORGANIZATION'));
      }
      const roles = await tx.role.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        orderBy: { id: 'asc' },
      });
      for (const role of roles) {
        const key = `sales.discountLimit.${role.id}`;
        const row = byKey.get(key) ?? null;
        const fallback = role.isSystem
          ? (DEFAULT_DISCOUNT_LIMIT_BP[role.name as keyof typeof DEFAULT_DISCOUNT_LIMIT_BP] ??
            defaultDiscountLimitForRole(role.name))
          : 0;
        const value = row ? row.value : fallback;
        items.push(serializeSetting(row, key, value, 'ORGANIZATION'));
      }
      return { items, nextCursor: null };
    });
  }

  private async requireBranch(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    branchId: string,
  ): Promise<void> {
    const branch = await tx.branch.findFirst({
      where: { id: branchId, organizationId: auth.organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) throw notFound('Branch not found');
    assertBranchAllowed(auth, branchId);
  }

  async listBranch(auth: AuthContext, branchId: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.requireBranch(tx, auth, branchId);
      const [branchRows, orgRows] = await Promise.all([
        tx.branchSetting.findMany({
          where: { organizationId: auth.organizationId, branchId, deletedAt: null },
        }),
        tx.organizationSetting.findMany({
          where: { organizationId: auth.organizationId, deletedAt: null },
        }),
      ]);
      const branchByKey = new Map(branchRows.map((row) => [row.key, row]));
      const orgByKey = new Map(orgRows.map((row) => [row.key, row]));
      const items: Array<ReturnType<typeof serializeSetting>> = [];
      for (const key of FIXED_SETTING_KEYS) {
        if (!BRANCH_SETTING_KEYS.has(key)) continue;
        const branchRow = branchByKey.get(key) ?? null;
        const orgRow = orgByKey.get(key) ?? null;
        if (branchRow) {
          items.push(serializeSetting(branchRow, key, branchRow.value, 'BRANCH', branchId));
        } else if (orgRow) {
          items.push(serializeSetting(null, key, orgRow.value, 'ORGANIZATION', branchId));
        } else {
          items.push(
            serializeSetting(
              null,
              key,
              SETTING_DEFAULTS[key as FixedSettingKey],
              'ORGANIZATION',
              branchId,
            ),
          );
        }
      }
      return { items, nextCursor: null };
    });
  }

  private async assertKeyUsable(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    key: string,
  ): Promise<void> {
    knownKeyOrThrow(key);
    const roleId = discountLimitRoleId(key);
    if (roleId !== null) {
      const role = await tx.role.findFirst({
        where: { id: roleId, organizationId: auth.organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!role) throw new ApiError(422, 'UNKNOWN_SETTING', 'Unknown setting key');
    }
  }

  async putOrganization(auth: AuthContext, key: string, input: SettingPutInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      await this.assertKeyUsable(tx, auth, key);
      const value = validateValue(key, input.value);
      const existing = await tx.organizationSetting.findUnique({
        where: { organizationId_key: { organizationId: auth.organizationId, key } },
      });
      if (existing && existing.deletedAt !== null) {
        // Treat a soft-deleted setting as absent.
      }
      const currentVersion = existing && existing.deletedAt === null ? existing.version : 0;
      if (input.version !== undefined && input.version !== currentVersion) {
        throw conflict('VERSION_CONFLICT', 'The setting was changed by someone else');
      }
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      let row;
      if (existing) {
        row = await tx.organizationSetting.update({
          where: { id: existing.id },
          data: {
            value: value as Prisma.InputJsonValue,
            version: { increment: 1 },
            deletedAt: null,
            updatedBy: auth.memberId,
            updatedAt: now,
            lastSeq: seq,
          },
        });
      } else {
        row = await tx.organizationSetting.create({
          data: {
            id: uuidv7(),
            organizationId: auth.organizationId,
            key,
            value: value as Prisma.InputJsonValue,
            version: 1,
            createdBy: auth.memberId,
            updatedBy: auth.memberId,
            updatedAt: now,
            lastSeq: seq,
          },
        });
      }
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'setting', entityId: row.id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'setting.update',
        entityType: 'setting',
        entityId: row.id,
        before: existing ? { key, value: existing.value, version: existing.version } : { key },
        after: { key, value: row.value, version: row.version },
        ip,
      });
      return serializeSetting(row, key, row.value, 'ORGANIZATION');
    });
  }

  async putBranch(
    auth: AuthContext,
    branchId: string,
    key: string,
    input: SettingPutInput,
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      await this.requireBranch(tx, auth, branchId);
      await this.assertKeyUsable(tx, auth, key);
      if (isOrganizationWideKey(key)) {
        throw validationFailed(
          [
            {
              path: 'key',
              code: 'custom',
              message: 'This setting key is organization-wide and cannot be set per branch',
            },
          ],
          'This setting key is organization-wide and cannot be set per branch',
        );
      }
      const value = validateValue(key, input.value);
      const existing = await tx.branchSetting.findUnique({
        where: {
          organizationId_branchId_key: { organizationId: auth.organizationId, branchId, key },
        },
      });
      const currentVersion = existing && existing.deletedAt === null ? existing.version : 0;
      if (input.version !== undefined && input.version !== currentVersion) {
        throw conflict('VERSION_CONFLICT', 'The setting was changed by someone else');
      }
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      let row;
      if (existing) {
        row = await tx.branchSetting.update({
          where: { id: existing.id },
          data: {
            value: value as Prisma.InputJsonValue,
            version: { increment: 1 },
            deletedAt: null,
            updatedBy: auth.memberId,
            updatedAt: now,
            lastSeq: seq,
          },
        });
      } else {
        row = await tx.branchSetting.create({
          data: {
            id: uuidv7(),
            organizationId: auth.organizationId,
            branchId,
            key,
            value: value as Prisma.InputJsonValue,
            version: 1,
            createdBy: auth.memberId,
            updatedBy: auth.memberId,
            updatedAt: now,
            lastSeq: seq,
          },
        });
      }
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'setting', entityId: row.id, branchId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'setting.update',
        entityType: 'setting',
        entityId: row.id,
        before: existing
          ? { key, branchId, value: existing.value, version: existing.version }
          : { key, branchId },
        after: { key, branchId, value: row.value, version: row.version },
        ip,
      });
      return serializeSetting(row, key, row.value, 'BRANCH', branchId);
    });
  }
}
