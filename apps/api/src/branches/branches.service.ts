import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { conflict, notFound } from '../common/errors.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { serializeBranch } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import { isBranchAllowed } from '../common/access.js';
import type { BranchCreateInput, BranchPatchInput } from '../common/request-schemas.js';
import type { AuthContext } from '../auth/auth.types.js';

@Injectable()
export class BranchesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  async list(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.branch.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        orderBy: { id: 'asc' },
      });
      const visible = rows.filter((row) => isBranchAllowed(auth, row.id));
      const page = paginate(visible, query);
      return { items: page.items.map(serializeBranch), nextCursor: page.nextCursor };
    });
  }

  async create(auth: AuthContext, input: BranchCreateInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const taken = await tx.branch.findFirst({
        where: { organizationId: auth.organizationId, code: input.code },
      });
      if (taken) throw conflict('BRANCH_CODE_TAKEN', 'This branch code is already in use');
      const count = await tx.branch.count({
        where: { organizationId: auth.organizationId, deletedAt: null },
      });
      await this.entitlements.requireLimit(
        tx,
        auth.organizationId,
        'branches.max',
        count,
        'LIMIT_REACHED',
      );
      const now = new Date();
      const id = uuidv7();
      const branch = await tx.branch.create({
        data: {
          id,
          organizationId: auth.organizationId,
          code: input.code,
          name: input.name,
          address: input.address ?? null,
          phone: input.phone ?? null,
          timeZone: input.timeZone,
          isActive: true,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.branch.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'branch', entityId: id, branchId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'branch.create',
        entityType: 'branch',
        entityId: id,
        after: { code: branch.code, name: branch.name },
        ip,
      });
      return serializeBranch(branch);
    });
  }

  async update(auth: AuthContext, id: string, input: BranchPatchInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.branch.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Branch not found');
      if (before.version !== input.version) {
        throw conflict('VERSION_CONFLICT', 'The branch was changed by someone else');
      }
      const now = new Date();
      const updated = await tx.branch.updateMany({
        where: { id, organizationId: auth.organizationId, version: input.version },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.address !== undefined ? { address: input.address } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw conflict('VERSION_CONFLICT', 'The branch was changed by someone else');
      }
      const after = await tx.branch.findUniqueOrThrow({ where: { id } });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.branch.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'branch', entityId: id, branchId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'branch.update',
        entityType: 'branch',
        entityId: id,
        before: {
          name: before.name,
          address: before.address,
          phone: before.phone,
          timeZone: before.timeZone,
        },
        after: {
          name: after.name,
          address: after.address,
          phone: after.phone,
          timeZone: after.timeZone,
        },
        ip,
      });
      return serializeBranch(after);
    });
  }

  async deactivate(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const branch = await tx.branch.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!branch) throw notFound('Branch not found');
      if (branch.deletedAt !== null) return;
      await this.ensureNoActiveDevices(tx, auth.organizationId, id);
      const now = new Date();
      await tx.branch.update({
        where: { id },
        data: {
          isActive: false,
          deletedAt: now,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.branch.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'branch', entityId: id, branchId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'branch.deactivate',
        entityType: 'branch',
        entityId: id,
        ip,
      });
    });
  }

  private async ensureNoActiveDevices(
    tx: Prisma.TransactionClient,
    organizationId: string,
    branchId: string,
  ): Promise<void> {
    const active = await tx.device.count({
      where: { organizationId, branchId, status: 'ACTIVE' },
    });
    if (active > 0) {
      throw conflict(
        'BRANCH_HAS_ACTIVE_DEVICES',
        'Revoke or replace the active devices of this branch first',
      );
    }
  }
}
