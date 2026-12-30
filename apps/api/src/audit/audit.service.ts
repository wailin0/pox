import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { uuidv7 } from '../common/ids.js';

export type ActorType = 'USER' | 'DEVICE' | 'PLATFORM' | 'SYSTEM';

export interface AuditInput {
  readonly organizationId: string | null;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly deviceId?: string | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly ip?: string | null;
  readonly occurredAt?: Date;
}

function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

/**
 * Append-only audit trail (SECURITY.md §7). Never include passwords, PINs,
 * tokens, full payloads or customer contact details in `before`/`after`.
 */
@Injectable()
export class AuditService {
  async log(tx: Prisma.TransactionClient, input: AuditInput): Promise<void> {
    const before = toJson(input.before);
    const after = toJson(input.after);
    await tx.auditLog.create({
      data: {
        id: uuidv7(),
        organizationId: input.organizationId,
        actorType: input.actorType,
        actorId: input.actorId,
        deviceId: input.deviceId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        ...(before !== undefined ? { before } : {}),
        ...(after !== undefined ? { after } : {}),
        ip: input.ip ?? null,
        occurredAt: input.occurredAt ?? new Date(),
        receivedAt: new Date(),
      },
    });
  }
}
