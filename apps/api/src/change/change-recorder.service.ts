import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { uuidv7 } from '../common/ids.js';
import { ORG_ID_SETTING, PLATFORM_SETTING } from '../index.js';

export type ChangeAction = 'UPSERT' | 'DELETE';

export interface ChangeEntry {
  readonly entityType: string;
  readonly entityId: string;
  readonly branchId?: string | null;
  readonly action: ChangeAction;
}

/**
 * Change recorder: every write from REST or sync takes the per-organization
 * sequence under a row lock and appends `change_log` rows with the same seq
 * (SYNC_ENGINE §5, §6). One transaction = one seq, many rows.
 */
@Injectable()
export class ChangeRecorder {
  /** Creates the head row for a new organization. */
  async createHead(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<{ lastSeq: bigint; syncEpoch: string }> {
    const syncEpoch = uuidv7();
    await tx.organizationSyncHead.create({
      data: { organizationId, lastSeq: 0n, syncEpoch },
    });
    return { lastSeq: 0n, syncEpoch };
  }

  /**
   * Ensures the head row exists, then locks it FOR UPDATE. The lock serializes
   * every change transaction of the organization until commit/rollback.
   */
  async lockHead(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<{ lastSeq: bigint; syncEpoch: string }> {
    const existing = await tx.organizationSyncHead.findUnique({
      where: { organizationId },
      select: { organizationId: true },
    });
    if (!existing) {
      await this.createHead(tx, organizationId);
    }
    const rows = await tx.$queryRaw<Array<{ last_seq: bigint; sync_epoch: string }>>`
      SELECT last_seq, sync_epoch FROM organization_sync_heads
      WHERE organization_id = ${organizationId}::uuid
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) throw new Error('Organization sync head is missing');
    return { lastSeq: BigInt(row.last_seq), syncEpoch: row.sync_epoch };
  }

  /** Locks the head row and allocates the next sequence number. */
  async nextSeq(tx: Prisma.TransactionClient, organizationId: string): Promise<bigint> {
    const head = await this.lockHead(tx, organizationId);
    const next = head.lastSeq + 1n;
    await tx.organizationSyncHead.update({
      where: { organizationId },
      data: { lastSeq: next },
    });
    return next;
  }

  /** Appends change rows for a previously allocated seq. */
  async record(
    tx: Prisma.TransactionClient,
    organizationId: string,
    seq: bigint,
    entries: readonly ChangeEntry[],
  ): Promise<void> {
    if (entries.length === 0) return;
    await tx.changeLog.createMany({
      data: entries.map((entry) => ({
        organizationId,
        seq,
        entityType: entry.entityType,
        entityId: entry.entityId,
        branchId: entry.branchId ?? null,
        action: entry.action,
      })),
    });
  }

  /**
   * Convenience for transactions that only record one or more changes:
   * allocates a seq and appends rows. Callers that also set `lastSeq` on the
   * touched rows should call `nextSeq` first and `record` afterwards.
   */
  async recordNew(
    tx: Prisma.TransactionClient,
    organizationId: string,
    entries: readonly ChangeEntry[],
  ): Promise<bigint> {
    const seq = await this.nextSeq(tx, organizationId);
    await this.record(tx, organizationId, seq, entries);
    return seq;
  }
}

/** Names exported for callers that build session settings explicitly. */
export const RLS_ORG_SETTING = ORG_ID_SETTING;
export const RLS_PLATFORM_SETTING = PLATFORM_SETTING;
