import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../common/errors.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { serializeTaxRate } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import type { TaxRateCreateInput, TaxRatePatchInput } from '../common/request-schemas.js';
import type { AuthContext } from '../auth/auth.types.js';

@Injectable()
export class TaxRatesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.taxRate.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return { items: page.items.map(serializeTaxRate), nextCursor: page.nextCursor };
    });
  }

  async create(auth: AuthContext, input: TaxRateCreateInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const now = new Date();
      const id = uuidv7();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const row = await tx.taxRate.create({
        data: {
          id,
          organizationId: auth.organizationId,
          name: input.name,
          rateBp: input.rateBp,
          isInclusive: input.isInclusive,
          isActive: input.isActive ?? true,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'tax_rate', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'tax_rate.create',
        entityType: 'tax_rate',
        entityId: id,
        after: { name: row.name, rateBp: row.rateBp, isInclusive: row.isInclusive },
        ip,
      });
      return serializeTaxRate(row);
    });
  }

  async update(auth: AuthContext, id: string, input: TaxRatePatchInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.taxRate.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Tax rate not found');
      if (before.version !== input.version) {
        throw conflict('VERSION_CONFLICT', 'The tax rate was changed by someone else');
      }
      const now = new Date();
      const updated = await tx.taxRate.updateMany({
        where: { id, organizationId: auth.organizationId, version: input.version },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.rateBp !== undefined ? { rateBp: input.rateBp } : {}),
          ...(input.isInclusive !== undefined ? { isInclusive: input.isInclusive } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw conflict('VERSION_CONFLICT', 'The tax rate was changed by someone else');
      }
      const after = await tx.taxRate.findUniqueOrThrow({ where: { id } });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.taxRate.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'tax_rate', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'tax_rate.update',
        entityType: 'tax_rate',
        entityId: id,
        before: {
          name: before.name,
          rateBp: before.rateBp,
          isInclusive: before.isInclusive,
          isActive: before.isActive,
        },
        after: {
          name: after.name,
          rateBp: after.rateBp,
          isInclusive: after.isInclusive,
          isActive: after.isActive,
        },
        ip,
      });
      return serializeTaxRate(after);
    });
  }
}
