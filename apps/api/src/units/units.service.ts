import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../common/errors.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { serializeUnit } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import type { UnitCreateInput, UnitPatchInput } from '../common/request-schemas.js';
import type { AuthContext } from '../auth/auth.types.js';

@Injectable()
export class UnitsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.unit.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return { items: page.items.map(serializeUnit), nextCursor: page.nextCursor };
    });
  }

  async create(auth: AuthContext, input: UnitCreateInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const now = new Date();
      const id = uuidv7();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const row = await tx.unit.create({
        data: {
          id,
          organizationId: auth.organizationId,
          code: input.code,
          nameEn: input.nameEn,
          nameMy: input.nameMy ?? null,
          allowsFraction: input.allowsFraction,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'unit', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'unit.create',
        entityType: 'unit',
        entityId: id,
        after: { code: row.code, nameEn: row.nameEn, allowsFraction: row.allowsFraction },
        ip,
      });
      return serializeUnit(row);
    });
  }

  async update(auth: AuthContext, id: string, input: UnitPatchInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.unit.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Unit not found');
      if (before.version !== input.version) {
        throw conflict('VERSION_CONFLICT', 'The unit was changed by someone else');
      }
      const now = new Date();
      const updated = await tx.unit.updateMany({
        where: { id, organizationId: auth.organizationId, version: input.version },
        data: {
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
          ...(input.nameMy !== undefined ? { nameMy: input.nameMy } : {}),
          ...(input.allowsFraction !== undefined ? { allowsFraction: input.allowsFraction } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw conflict('VERSION_CONFLICT', 'The unit was changed by someone else');
      }
      const after = await tx.unit.findUniqueOrThrow({ where: { id } });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.unit.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'unit', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'unit.update',
        entityType: 'unit',
        entityId: id,
        before: {
          code: before.code,
          nameEn: before.nameEn,
          nameMy: before.nameMy,
          allowsFraction: before.allowsFraction,
        },
        after: {
          code: after.code,
          nameEn: after.nameEn,
          nameMy: after.nameMy,
          allowsFraction: after.allowsFraction,
        },
        ip,
      });
      return serializeUnit(after);
    });
  }
}
