import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import { CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { parseListQuery } from '../common/pagination.js';
import { parseUuid } from '../common/zod.js';

@Controller('audit-logs')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class AuditController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get()
  @RequirePermissions('audit.view')
  async list(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const listQuery = parseListQuery(query);
    const actorId =
      typeof query.actorId === 'string' && query.actorId
        ? parseUuid(query.actorId, 'actorId')
        : undefined;
    const action = typeof query.action === 'string' && query.action ? query.action : undefined;
    const from = typeof query.from === 'string' && query.from ? new Date(query.from) : undefined;
    const to = typeof query.to === 'string' && query.to ? new Date(query.to) : undefined;

    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(actorId ? { actorId } : {}),
          ...(action ? { action } : {}),
          ...(from || to
            ? {
                occurredAt: {
                  ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
                  ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
                },
              }
            : {}),
        },
        orderBy: { occurredAt: 'desc' },
        take: listQuery.limit + 1,
      });
      const hasMore = rows.length > listQuery.limit;
      const items = hasMore ? rows.slice(0, listQuery.limit) : rows;
      return {
        items: items.map((r) => ({
          id: r.id,
          actorType: r.actorType,
          actorId: r.actorId,
          deviceId: r.deviceId,
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId,
          before: r.before,
          after: r.after,
          occurredAt: r.occurredAt.toISOString(),
          receivedAt: r.receivedAt.toISOString(),
        })),
        nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null,
      };
    });
  }
}
