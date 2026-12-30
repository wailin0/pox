import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { serializePermission, serializeRole } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import type { RoleCreateInput, RolePatchInput } from '../common/request-schemas.js';
import type { AuthContext } from '../auth/auth.types.js';

const ROLE_INCLUDE = {
  rolePermissions: { include: { permission: true } },
} satisfies Prisma.RoleInclude;

type RoleWithPermissions = Prisma.RoleGetPayload<{ include: typeof ROLE_INCLUDE }>;

function permissionCodesOf(role: RoleWithPermissions): string[] {
  return role.rolePermissions.map((rp) => rp.permission.code);
}

function assertCanGrant(auth: AuthContext, codes: readonly string[]): void {
  for (const code of codes) {
    if (!auth.permissions.has(code)) {
      throw forbidden(`Cannot grant a permission you do not hold: ${code}`);
    }
  }
}

@Injectable()
export class RolesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async listRoles(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.role.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        include: ROLE_INCLUDE,
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((role) => serializeRole(role, permissionCodesOf(role))),
        nextCursor: page.nextCursor,
      };
    });
  }

  async listPermissions(query: ListQuery) {
    return this.prisma.platform(async (tx) => {
      const rows = await tx.permission.findMany({ orderBy: { id: 'asc' } });
      const page = paginate(rows, query);
      return { items: page.items.map(serializePermission), nextCursor: page.nextCursor };
    });
  }

  private async permissionIdsByCode(
    tx: Prisma.TransactionClient,
    codes: readonly string[],
  ): Promise<Map<string, string>> {
    const permissions = await tx.permission.findMany();
    const byCode = new Map(permissions.map((p) => [p.code, p.id]));
    for (const code of codes) {
      if (!byCode.has(code)) {
        throw validationFailed([{ path: 'permissions', code: 'unknown_permission' }]);
      }
    }
    return byCode;
  }

  async create(auth: AuthContext, input: RoleCreateInput, ip: string) {
    const codes = [...new Set(input.permissions)];
    assertCanGrant(auth, codes);
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const duplicate = await tx.role.findFirst({
        where: {
          organizationId: auth.organizationId,
          deletedAt: null,
          name: { equals: input.name, mode: 'insensitive' },
        },
      });
      if (duplicate) throw conflict('NAME_TAKEN', 'A role with this name already exists');
      const byCode = await this.permissionIdsByCode(tx, codes);
      const id = uuidv7();
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.role.create({
        data: {
          id,
          organizationId: auth.organizationId,
          name: input.name,
          isSystem: false,
          version: 1,
          lastSeq: seq,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      if (codes.length > 0) {
        await tx.rolePermission.createMany({
          data: codes.map((code) => ({
            organizationId: auth.organizationId,
            roleId: id,
            permissionId: byCode.get(code) ?? '',
          })),
        });
      }
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'role', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'role.create',
        entityType: 'role',
        entityId: id,
        after: { name: input.name, permissions: codes },
        ip,
      });
      const role = await tx.role.findUniqueOrThrow({ where: { id }, include: ROLE_INCLUDE });
      return serializeRole(role, permissionCodesOf(role));
    });
  }

  async update(auth: AuthContext, id: string, input: RolePatchInput, ip: string) {
    const requestedCodes = input.permissions ? [...new Set(input.permissions)] : undefined;
    if (requestedCodes) assertCanGrant(auth, requestedCodes);
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.role.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
        include: ROLE_INCLUDE,
      });
      if (!before) throw notFound('Role not found');
      if (before.isSystem) throw conflict('SYSTEM_ROLE', 'System roles cannot be changed');
      if (before.version !== input.version) {
        throw conflict('VERSION_CONFLICT', 'The role was changed by someone else');
      }
      if (input.name !== undefined) {
        const duplicate = await tx.role.findFirst({
          where: {
            organizationId: auth.organizationId,
            deletedAt: null,
            id: { not: id },
            name: { equals: input.name, mode: 'insensitive' },
          },
        });
        if (duplicate) throw conflict('NAME_TAKEN', 'A role with this name already exists');
      }
      const byCode = requestedCodes ? await this.permissionIdsByCode(tx, requestedCodes) : null;
      const now = new Date();
      const updated = await tx.role.updateMany({
        where: { id, organizationId: auth.organizationId, version: input.version },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw conflict('VERSION_CONFLICT', 'The role was changed by someone else');
      }
      if (requestedCodes && byCode) {
        await tx.rolePermission.deleteMany({
          where: { organizationId: auth.organizationId, roleId: id },
        });
        if (requestedCodes.length > 0) {
          await tx.rolePermission.createMany({
            data: requestedCodes.map((code) => ({
              organizationId: auth.organizationId,
              roleId: id,
              permissionId: byCode.get(code) ?? '',
            })),
          });
        }
        // Members holding this role see changed permissions immediately.
        await tx.organizationMember.updateMany({
          where: {
            organizationId: auth.organizationId,
            userRoles: { some: { roleId: id } },
          },
          data: { permissionsVersion: { increment: 1 } },
        });
      }
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.role.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'role', entityId: id, action: 'UPSERT' },
      ]);
      const after = await tx.role.findUniqueOrThrow({ where: { id }, include: ROLE_INCLUDE });
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'role.update',
        entityType: 'role',
        entityId: id,
        before: { name: before.name, permissions: permissionCodesOf(before) },
        after: { name: after.name, permissions: permissionCodesOf(after) },
        ip,
      });
      return serializeRole(after, permissionCodesOf(after));
    });
  }

  async remove(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const role = await tx.role.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!role) throw notFound('Role not found');
      if (role.isSystem) throw conflict('SYSTEM_ROLE', 'System roles cannot be deleted');
      const assigned = await tx.userRole.count({
        where: { organizationId: auth.organizationId, roleId: id },
      });
      const invited = await tx.staffInvitation.count({
        where: {
          organizationId: auth.organizationId,
          roleId: id,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      if (assigned > 0 || invited > 0) {
        throw conflict('ROLE_IN_USE', 'This role is still assigned or invited');
      }
      const now = new Date();
      await tx.role.update({
        where: { id },
        data: {
          deletedAt: now,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.role.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'role', entityId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'role.delete',
        entityType: 'role',
        entityId: id,
        before: { name: role.name },
        ip,
      });
    });
  }
}
