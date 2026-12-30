import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../common/errors.js';
import { serializeOrganization } from '../common/serializers.js';
import type { OrganizationPatchInput } from '../common/request-schemas.js';
import type { AuthContext } from '../auth/auth.types.js';

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async getCurrent(auth: AuthContext) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const org = await tx.organization.findFirst({
        where: { id: auth.organizationId, deletedAt: null },
      });
      if (!org) throw notFound('Organization not found');
      return serializeOrganization(org);
    });
  }

  async update(auth: AuthContext, input: OrganizationPatchInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.organization.findFirst({
        where: { id: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Organization not found');
      if (before.version !== input.version) {
        throw conflict('VERSION_CONFLICT', 'The organization was changed by someone else');
      }
      const now = new Date();
      const updated = await tx.organization.updateMany({
        where: { id: auth.organizationId, version: input.version },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.defaultLocale !== undefined ? { defaultLocale: input.defaultLocale } : {}),
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw conflict('VERSION_CONFLICT', 'The organization was changed by someone else');
      }
      const after = await tx.organization.findUniqueOrThrow({ where: { id: auth.organizationId } });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'organization', entityId: auth.organizationId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'organization.update',
        entityType: 'organization',
        entityId: auth.organizationId,
        before: { name: before.name, defaultLocale: before.defaultLocale },
        after: { name: after.name, defaultLocale: after.defaultLocale },
        ip,
      });
      return serializeOrganization(after);
    });
  }
}
