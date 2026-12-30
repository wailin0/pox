import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { operationEnvelopeSchema, type OperationEnvelope, type PushRequest } from '@pos/validation';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import {
  deviceQuarantineSigningMessage,
  isValidP256PublicJwk,
  verifyDeviceSignature,
  type DevicePublicKeyJwk,
} from '../auth/device-crypto.js';
import type { AuthContext, DeviceAuthContext } from '../auth/auth.types.js';
import { canonicalJson, sha256, sha256Base64Url, sha256Hex } from '../common/crypto.js';
import { ApiError, conflict, notFound, validationFailed } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { SyncDispatcherService } from './sync-dispatcher.service.js';
import { loadEntityDataForDevice } from './sync-serializer.js';
import type { SyncOpResult } from './sync.types.js';

const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;
const CHANGE_RETENTION_DAYS = 90;
const HISTORY_DAYS = 180;
const QUARANTINE_BACKLOG_LIMIT = 10_000;
const POISON_THRESHOLD = 5;

export const BOOTSTRAP_ENTITIES = [
  'organizations',
  'branches',
  'settings',
  'roles',
  'members',
  'units',
  'taxRates',
  'productCategories',
  'products',
  'productVariants',
  'productUnits',
  'productBarcodes',
  'productPrices',
  'expenseCategories',
  'customers',
  'suppliers',
  'inventory',
  'purchases',
  'cashSessions',
  'sales',
  'syncConflicts',
] as const;

export type BootstrapEntityName = (typeof BOOTSTRAP_ENTITIES)[number];

function toPrismaBytes(buf: Buffer): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function payloadHashOf(envelope: OperationEnvelope): Uint8Array<ArrayBuffer> {
  return toPrismaBytes(
    sha256(
      canonicalJson({
        type: envelope.type,
        payloadVersion: envelope.payloadVersion,
        payload: envelope.payload,
      }),
    ),
  );
}

function envelopeHashOf(envelope: unknown): Uint8Array<ArrayBuffer> {
  return toPrismaBytes(sha256(canonicalJson(envelope)));
}

function buffersEqual(a: Buffer | Uint8Array, b: Buffer | Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Inject(SyncDispatcherService) private readonly dispatcher: SyncDispatcherService,
  ) {}

  // -------------------------------------------------------------------------
  // Push (SYNC_ENGINE §5)
  // -------------------------------------------------------------------------

  async push(device: DeviceAuthContext, input: PushRequest) {
    const started = Date.now();
    const sorted = [...input.operations].sort((a, b) => a.deviceSeq - b.deviceSeq);
    const results: SyncOpResult[] = [];
    let appliedCount = 0;
    let duplicateCount = 0;
    let rejectedCount = 0;
    let currentEpoch = input.syncEpoch;
    let stopWithRetry = false;

    for (const op of sorted) {
      if (stopWithRetry) {
        results.push({ opId: op.opId, status: 'NOT_PROCESSED' });
        continue;
      }

      if (op.branchId !== device.branchId) {
        rejectedCount += 1;
        results.push({
          opId: op.opId,
          status: 'REJECTED',
          code: 'BRANCH_MISMATCH',
          message: 'Operation branchId does not match authenticated device branch',
        });
        continue;
      }

      const res = await this.processSingleOperation({
        organizationId: device.organizationId,
        branchId: device.branchId,
        deviceId: device.deviceId,
        batchId: input.batchId,
        envelope: op,
      });

      currentEpoch = res.syncEpoch;
      results.push(res.result);

      if (res.result.status === 'APPLIED' || res.result.status === 'APPLIED_WITH_CONFLICT') {
        appliedCount += 1;
      } else if (res.result.status === 'DUPLICATE') {
        duplicateCount += 1;
      } else if (res.result.status === 'REJECTED') {
        rejectedCount += 1;
      } else if (res.result.status === 'RETRY') {
        stopWithRetry = true;
      }
    }

    // Record sync batch telemetry and update device_sync_states.
    const now = new Date();
    const maxSeq = sorted.reduce((m, o) => Math.max(m, o.deviceSeq), 0);
    await this.prisma.tenant(device.organizationId, async (tx) => {
      await tx.syncBatch.create({
        data: {
          id: uuidv7(),
          organizationId: device.organizationId,
          deviceId: device.deviceId,
          opCount: sorted.length,
          appliedCount,
          duplicateCount,
          rejectedCount,
          durationMs: Math.max(0, Date.now() - started),
        },
      });
      await tx.device.update({
        where: { id: device.deviceId },
        data: { lastSeenAt: now },
      });
      const existingState = await tx.deviceSyncState.findUnique({
        where: {
          organizationId_deviceId: {
            organizationId: device.organizationId,
            deviceId: device.deviceId,
          },
        },
      });
      if (existingState) {
        const nextDeviceSeq = BigInt(Math.max(Number(existingState.lastDeviceSeq), maxSeq));
        await tx.deviceSyncState.update({
          where: {
            organizationId_deviceId: {
              organizationId: device.organizationId,
              deviceId: device.deviceId,
            },
          },
          data: {
            lastDeviceSeq: nextDeviceSeq,
            lastPushAt: now,
            updatedAt: now,
          },
        });
      }
    });

    return {
      serverTime: now.toISOString(),
      syncEpoch: currentEpoch,
      results,
    };
  }

  private async processSingleOperation(params: {
    organizationId: string;
    branchId: string;
    deviceId: string;
    batchId: string;
    envelope: OperationEnvelope;
  }): Promise<{ result: SyncOpResult; syncEpoch: string }> {
    const { organizationId, branchId, deviceId, batchId, envelope } = params;
    const hash = payloadHashOf(envelope);
    const receivedAt = new Date();

    try {
      return await this.prisma.tenant(organizationId, async (tx) => {
        // 1. Lock per-organization sync head FIRST (SYNC_ENGINE §5).
        const head = await this.changes.lockHead(tx, organizationId);

        // 2. Check idempotency by (organization_id, op_id).
        const prior = await tx.syncOperation.findUnique({
          where: { organizationId_opId: { organizationId, opId: envelope.opId } },
        });
        if (prior) {
          if (buffersEqual(prior.payloadHash, hash)) {
            const stored = (prior.result as Record<string, unknown> | null) ?? {};
            return {
              syncEpoch: head.syncEpoch,
              result: {
                opId: envelope.opId,
                status: 'DUPLICATE',
                serverSeq: Number(prior.serverSeq),
                conflicts: (stored.conflicts as SyncOpResult['conflicts']) ?? [],
                ...(stored.record !== undefined
                  ? { record: stored.record as Record<string, unknown> }
                  : {}),
              },
            };
          }
          await this.recordRejection(
            tx,
            organizationId,
            deviceId,
            envelope.opId,
            'IDEMPOTENCY_KEY_REUSED',
            {
              deviceSeq: envelope.deviceSeq,
            },
          );
          return {
            syncEpoch: head.syncEpoch,
            result: {
              opId: envelope.opId,
              status: 'REJECTED',
              code: 'IDEMPOTENCY_KEY_REUSED',
              message: 'Operation id was already used with a different payload',
            },
          };
        }

        // 3. Check if previously discarded in quarantine review (DEVICE_MANAGEMENT §5).
        const discarded = await tx.quarantinedOperation.findFirst({
          where: { organizationId, opId: envelope.opId, decision: 'DISCARDED' },
          select: { id: true },
        });
        if (discarded) {
          return {
            syncEpoch: head.syncEpoch,
            result: {
              opId: envelope.opId,
              status: 'REJECTED',
              code: 'OPERATION_DISCARDED',
              message: 'This operation was discarded during quarantine review',
            },
          };
        }

        // 4. Check device sequence collision (cloned browser profile -> DEVICE_SEQUENCE_CONFLICT).
        const seqCollision = await tx.syncOperation.findUnique({
          where: {
            deviceId_deviceSeq: {
              deviceId,
              deviceSeq: BigInt(envelope.deviceSeq),
            },
          },
          select: { opId: true },
        });
        if (seqCollision && seqCollision.opId !== envelope.opId) {
          await this.recordRejection(
            tx,
            organizationId,
            deviceId,
            envelope.opId,
            'DEVICE_SEQUENCE_CONFLICT',
            { deviceSeq: envelope.deviceSeq, existingOpId: seqCollision.opId },
          );
          return {
            syncEpoch: head.syncEpoch,
            result: {
              opId: envelope.opId,
              status: 'REJECTED',
              code: 'DEVICE_SEQUENCE_CONFLICT',
              message: 'Another operation already used this device sequence number',
            },
          };
        }

        // 5. Allocate next sequence number and dispatch domain handler.
        const nextSeq = head.lastSeq + 1n;
        const { outcome, savedConflicts } = await this.dispatcher.execute(tx, {
          organizationId,
          branchId,
          deviceId,
          envelope,
          seq: nextSeq,
          receivedAt,
        });

        if (outcome.kind === 'BLOCKED') {
          return {
            syncEpoch: head.syncEpoch,
            result: {
              opId: envelope.opId,
              status: 'BLOCKED',
              code: 'BLOCKED',
              ...(outcome.message ? { message: outcome.message } : {}),
            },
          };
        }

        if (outcome.kind === 'REJECTED') {
          await this.recordRejection(
            tx,
            organizationId,
            deviceId,
            envelope.opId,
            outcome.code ?? 'REJECTED',
            { message: outcome.message ?? null },
          );
          return {
            syncEpoch: head.syncEpoch,
            result: {
              opId: envelope.opId,
              status: 'REJECTED',
              code: outcome.code ?? 'REJECTED',
              ...(outcome.message ? { message: outcome.message } : {}),
            },
          };
        }

        // Applied: advance sync head and persist sync_operations idempotency row.
        await tx.organizationSyncHead.update({
          where: { organizationId },
          data: { lastSeq: nextSeq },
        });

        const status = savedConflicts.length > 0 ? 'APPLIED_WITH_CONFLICT' : 'APPLIED';
        const storedResult: Record<string, unknown> = {
          status,
          serverSeq: Number(nextSeq),
          conflicts: savedConflicts,
          ...(outcome.record !== undefined ? { record: outcome.record } : {}),
        };

        await tx.syncOperation.create({
          data: {
            organizationId,
            opId: envelope.opId,
            deviceId,
            deviceSeq: BigInt(envelope.deviceSeq),
            type: envelope.type,
            payloadVersion: envelope.payloadVersion,
            branchId,
            payload: envelope.payload as Prisma.InputJsonValue,
            payloadHash: hash,
            actorMemberId: envelope.actorMemberId,
            occurredAt: new Date(envelope.occurredAt),
            receivedAt,
            status,
            result: storedResult as Prisma.InputJsonValue,
            serverSeq: nextSeq,
            batchId,
          },
        });

        return {
          syncEpoch: head.syncEpoch,
          result: {
            opId: envelope.opId,
            status,
            serverSeq: Number(nextSeq),
            conflicts: savedConflicts,
            ...(outcome.record !== undefined ? { record: outcome.record } : {}),
          },
        };
      });
    } catch (error) {
      this.logger.error(
        `Sync operation ${envelope.opId} (${envelope.type}) failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Track poison operations: after 5 internal failures, mark REJECTED POISON_OPERATION (SYNC_ENGINE §5.1).
      const attempts = await this.prisma.tenant(organizationId, async (tx) => {
        const rej = await this.recordRejection(
          tx,
          organizationId,
          deviceId,
          envelope.opId,
          'INTERNAL_FAILURE',
          { message: error instanceof Error ? error.message : 'Unknown error' },
        );
        const head = await tx.organizationSyncHead.findUnique({ where: { organizationId } });
        return { attempts: rej.attempts, syncEpoch: head?.syncEpoch ?? '' };
      });

      if (attempts.attempts >= POISON_THRESHOLD) {
        return {
          syncEpoch: attempts.syncEpoch,
          result: {
            opId: envelope.opId,
            status: 'REJECTED',
            code: 'POISON_OPERATION',
            message: 'Operation failed repeatedly and was moved to needs attention',
          },
        };
      }
      return {
        syncEpoch: attempts.syncEpoch,
        result: {
          opId: envelope.opId,
          status: 'RETRY',
          code: 'RETRY',
          message: 'Temporary server error',
        },
      };
    }
  }

  private async recordRejection(
    tx: Prisma.TransactionClient,
    organizationId: string,
    deviceId: string,
    opId: string,
    code: string,
    details: Record<string, unknown>,
  ) {
    const existing = await tx.syncRejection.findUnique({
      where: { organizationId_opId: { organizationId, opId } },
    });
    if (existing) {
      return tx.syncRejection.update({
        where: { id: existing.id },
        data: {
          code,
          details: details as Prisma.InputJsonValue,
          attempts: { increment: 1 },
        },
      });
    }
    return tx.syncRejection.create({
      data: {
        id: uuidv7(),
        organizationId,
        deviceId,
        opId,
        code,
        details: details as Prisma.InputJsonValue,
        attempts: 1,
      },
    });
  }

  // -------------------------------------------------------------------------
  // Pull (SYNC_ENGINE §6)
  // -------------------------------------------------------------------------

  async pull(device: DeviceAuthContext, cursor: number, rawLimit?: number) {
    const limit = Math.min(500, Math.max(1, rawLimit ?? 200));

    return this.prisma.tenant(device.organizationId, async (tx) => {
      // Check PUSH_ONLY / expired > 60d -> 402 PULL_PAUSED (API §9.1, SUBSCRIPTION §5–§6).
      const dev = await tx.device.findFirst({
        where: { id: device.deviceId, organizationId: device.organizationId },
      });
      if (dev?.accessMode === 'PUSH_ONLY') {
        const pushOnlyAgeDays = dev.pushOnlySince
          ? (Date.now() - dev.pushOnlySince.getTime()) / (24 * 60 * 60 * 1000)
          : 0;
        if (pushOnlyAgeDays >= 30) {
          throw new ApiError(402, 'PULL_PAUSED', 'Updates are paused on this excess device');
        }
      }
      const sub = await tx.subscription.findUnique({
        where: { organizationId: device.organizationId },
      });
      if (sub && sub.status === 'EXPIRED') {
        const expiredDays = (Date.now() - sub.currentPeriodEnd.getTime()) / (24 * 60 * 60 * 1000);
        if (expiredDays > 60) {
          throw new ApiError(402, 'PULL_PAUSED', 'Subscription expired over 60 days ago');
        }
      }

      const head = await tx.organizationSyncHead.findUnique({
        where: { organizationId: device.organizationId },
      });
      const headSeq = Number(head?.lastSeq ?? 0n);
      const syncEpoch = head?.syncEpoch ?? '';

      // 90-day retention check -> 410 CURSOR_EXPIRED.
      if (cursor > 0 && cursor < headSeq) {
        const oldest = await tx.changeLog.findFirst({
          where: { organizationId: device.organizationId },
          orderBy: { seq: 'asc' },
          select: { seq: true, changedAt: true },
        });
        const cutoff = new Date(Date.now() - CHANGE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
        if (oldest && Number(oldest.seq) > cursor + 1 && oldest.changedAt > cutoff) {
          throw new ApiError(
            410,
            'CURSOR_EXPIRED',
            'Pull cursor is older than retained change history',
          );
        }
      }

      // Read changes strictly > cursor. Never split one seq across pages!
      const rawRows = await tx.changeLog.findMany({
        where: {
          organizationId: device.organizationId,
          seq: { gt: BigInt(cursor) },
        },
        orderBy: [{ seq: 'asc' }, { entityType: 'asc' }, { entityId: 'asc' }],
        take: limit + 1,
      });

      let hasMore = rawRows.length > limit;
      let pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;

      // Never split a single seq across pages (SYNC_ENGINE §6).
      if (hasMore && pageRows.length > 0) {
        const lastRowSeq = pageRows[pageRows.length - 1]!.seq;
        const firstNextSeq = rawRows[limit]!.seq;
        if (lastRowSeq === firstNextSeq) {
          const extra = await tx.changeLog.findMany({
            where: { organizationId: device.organizationId, seq: lastRowSeq },
          });
          const existingIds = new Set(
            pageRows.map((r) => `${r.seq}:${r.entityType}:${r.entityId}`),
          );
          for (const e of extra) {
            const k = `${e.seq}:${e.entityType}:${e.entityId}`;
            if (!existingIds.has(k)) pageRows = [...pageRows, e];
          }
          const moreAfter = await tx.changeLog.count({
            where: { organizationId: device.organizationId, seq: { gt: lastRowSeq } },
          });
          hasMore = moreAfter > 0;
        }
      }

      const nextCursor =
        pageRows.length > 0
          ? Number(pageRows[pageRows.length - 1]!.seq)
          : Math.max(cursor, headSeq);

      // Deduplicate by (entityType, entityId), keeping the latest seq in this page.
      // Filtered-out rows still advance nextCursor.
      const dedup = new Map<string, (typeof pageRows)[number]>();
      for (const row of pageRows) {
        if (row.branchId !== null && row.branchId !== device.branchId) {
          continue;
        }
        dedup.set(`${row.entityType}:${row.entityId}`, row);
      }

      const changes: Array<{
        seq: number;
        entity: string;
        id: string;
        action: string;
        data: Record<string, unknown> | null;
      }> = [];

      for (const row of dedup.values()) {
        const data =
          row.action === 'DELETE'
            ? { lastSeq: Number(row.seq) }
            : await loadEntityDataForDevice(
                tx,
                device.organizationId,
                device.branchId,
                row.entityType,
                row.entityId,
              );
        changes.push({
          seq: Number(row.seq),
          entity: row.entityType,
          id: row.entityId,
          action: row.action,
          data,
        });
      }

      const now = new Date();
      await tx.deviceSyncState.updateMany({
        where: { organizationId: device.organizationId, deviceId: device.deviceId },
        data: { pulledSeq: BigInt(nextCursor), lastPullAt: now, updatedAt: now },
      });

      return {
        serverTime: now.toISOString(),
        syncEpoch,
        nextCursor,
        hasMore,
        changes,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Bootstrap (OFFLINE_ARCHITECTURE §4, API §9)
  // -------------------------------------------------------------------------

  async bootstrapStart(device: DeviceAuthContext) {
    return this.prisma.tenant(device.organizationId, async (tx) => {
      const dev = await tx.device.findFirst({
        where: { id: device.deviceId, organizationId: device.organizationId },
      });
      if (dev?.accessMode === 'PUSH_ONLY') {
        throw new ApiError(402, 'PULL_PAUSED', 'Push-only devices cannot re-bootstrap');
      }

      const head = await this.changes.lockHead(tx, device.organizationId);
      const historyCutoff = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000);
      const orgId = device.organizationId;
      const branchId = device.branchId;

      const manifest: Record<BootstrapEntityName, number> = {
        organizations: 1,
        branches: await tx.branch.count({ where: { organizationId: orgId, deletedAt: null } }),
        settings:
          (await tx.organizationSetting.count({
            where: { organizationId: orgId, deletedAt: null },
          })) +
          (await tx.branchSetting.count({
            where: { organizationId: orgId, branchId, deletedAt: null },
          })),
        roles: await tx.role.count({ where: { organizationId: orgId, deletedAt: null } }),
        members: await tx.organizationMember.count({
          where: {
            organizationId: orgId,
            deletedAt: null,
            status: 'ACTIVE',
            userRoles: { some: { OR: [{ branchId: null }, { branchId }] } },
          },
        }),
        units: await tx.unit.count({ where: { organizationId: orgId, deletedAt: null } }),
        taxRates: await tx.taxRate.count({ where: { organizationId: orgId, deletedAt: null } }),
        productCategories: await tx.productCategory.count({
          where: { organizationId: orgId, deletedAt: null },
        }),
        products: await tx.product.count({ where: { organizationId: orgId, deletedAt: null } }),
        productVariants: await tx.productVariant.count({
          where: { organizationId: orgId, deletedAt: null },
        }),
        productUnits: await tx.productUnit.count({
          where: { organizationId: orgId, deletedAt: null },
        }),
        productBarcodes: await tx.productBarcode.count({
          where: { organizationId: orgId, deletedAt: null },
        }),
        productPrices: await tx.productPrice.count({
          where: {
            organizationId: orgId,
            deletedAt: null,
            OR: [{ branchId: null }, { branchId }],
          },
        }),
        expenseCategories: await tx.expenseCategory.count({
          where: { organizationId: orgId, deletedAt: null },
        }),
        customers: await tx.customer.count({ where: { organizationId: orgId, deletedAt: null } }),
        suppliers: await tx.supplier.count({ where: { organizationId: orgId, deletedAt: null } }),
        inventory: await tx.inventory.count({ where: { organizationId: orgId, branchId } }),
        purchases: await tx.purchase.count({
          where: { organizationId: orgId, branchId, deletedAt: null, status: { not: 'CANCELLED' } },
        }),
        cashSessions: await tx.cashSession.count({
          where: { organizationId: orgId, branchId, occurredAt: { gte: historyCutoff } },
        }),
        sales: await tx.sale.count({
          where: { organizationId: orgId, branchId, occurredAt: { gte: historyCutoff } },
        }),
        syncConflicts: await tx.syncConflict.count({
          where: {
            organizationId: orgId,
            status: 'OPEN',
            OR: [{ branchId: null }, { branchId }],
          },
        }),
      };

      const bootstrapId = uuidv7();
      const now = new Date();
      await tx.bootstrapSession.create({
        data: {
          id: bootstrapId,
          organizationId: orgId,
          deviceId: device.deviceId,
          snapshotCursor: head.lastSeq,
          manifest: manifest as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(now.getTime() + BOOTSTRAP_TTL_MS),
        },
      });
      await tx.deviceSyncState.updateMany({
        where: { organizationId: orgId, deviceId: device.deviceId },
        data: { bootstrapStatus: 'IN_PROGRESS', updatedAt: now },
      });

      return {
        bootstrapId,
        snapshotCursor: Number(head.lastSeq),
        syncEpoch: head.syncEpoch,
        manifest,
      };
    });
  }

  async bootstrapPage(
    device: DeviceAuthContext,
    bootstrapId: string,
    entity: string,
    pageToken?: string,
  ) {
    if (!(BOOTSTRAP_ENTITIES as readonly string[]).includes(entity)) {
      throw validationFailed([{ path: 'entity', code: 'invalid_enum', message: 'Unknown entity' }]);
    }
    const pageSize = 200;
    const offset = pageToken ? Math.max(0, Number.parseInt(pageToken, 10) || 0) : 0;

    return this.prisma.tenant(device.organizationId, async (tx) => {
      const session = await tx.bootstrapSession.findFirst({
        where: {
          id: bootstrapId,
          organizationId: device.organizationId,
          deviceId: device.deviceId,
        },
      });
      if (!session) throw notFound('Bootstrap session not found');
      if (session.expiresAt <= new Date()) {
        throw new ApiError(410, 'BOOTSTRAP_EXPIRED', 'Bootstrap session has expired');
      }

      const orgId = device.organizationId;
      const branchId = device.branchId;
      const historyCutoff = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000);
      const ids = await this.bootstrapEntityIds(
        tx,
        orgId,
        branchId,
        entity as BootstrapEntityName,
        historyCutoff,
        offset,
        pageSize + 1,
      );
      const hasMore = ids.length > pageSize;
      const slice = hasMore ? ids.slice(0, pageSize) : ids;

      const entityTypeMap: Record<BootstrapEntityName, string> = {
        organizations: 'organization',
        branches: 'branch',
        settings: 'setting',
        roles: 'role',
        members: 'member',
        units: 'unit',
        taxRates: 'tax_rate',
        productCategories: 'product_category',
        products: 'product',
        productVariants: 'product_variant',
        productUnits: 'product_unit',
        productBarcodes: 'product_barcode',
        productPrices: 'product_price',
        expenseCategories: 'expense_category',
        customers: 'customer',
        suppliers: 'supplier',
        inventory: 'inventory',
        purchases: 'purchase',
        cashSessions: 'cash_session',
        sales: 'sale',
        syncConflicts: 'sync_conflict',
      };

      const items: Record<string, unknown>[] = [];
      const typeName = entityTypeMap[entity as BootstrapEntityName];
      for (const id of slice) {
        const data = await loadEntityDataForDevice(tx, orgId, branchId, typeName, id);
        if (data) items.push(data);
      }

      return {
        items,
        nextPageToken: hasMore ? String(offset + pageSize) : null,
      };
    });
  }

  private async bootstrapEntityIds(
    tx: Prisma.TransactionClient,
    orgId: string,
    branchId: string,
    entity: BootstrapEntityName,
    historyCutoff: Date,
    skip: number,
    take: number,
  ): Promise<string[]> {
    switch (entity) {
      case 'organizations':
        return skip === 0 ? [orgId] : [];
      case 'branches':
        return (
          await tx.branch.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'settings': {
        const orgIds = (
          await tx.organizationSetting.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            select: { id: true },
          })
        ).map((r) => r.id);
        const brIds = (
          await tx.branchSetting.findMany({
            where: { organizationId: orgId, branchId, deletedAt: null },
            orderBy: { id: 'asc' },
            select: { id: true },
          })
        ).map((r) => r.id);
        return [...orgIds, ...brIds].slice(skip, skip + take);
      }
      case 'roles':
        return (
          await tx.role.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'members':
        return (
          await tx.organizationMember.findMany({
            where: {
              organizationId: orgId,
              deletedAt: null,
              status: 'ACTIVE',
              userRoles: { some: { OR: [{ branchId: null }, { branchId }] } },
            },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'units':
        return (
          await tx.unit.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'taxRates':
        return (
          await tx.taxRate.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'productCategories':
        return (
          await tx.productCategory.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'products':
        return (
          await tx.product.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'productVariants':
        return (
          await tx.productVariant.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'productUnits':
        return (
          await tx.productUnit.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'productBarcodes':
        return (
          await tx.productBarcode.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'productPrices':
        return (
          await tx.productPrice.findMany({
            where: {
              organizationId: orgId,
              deletedAt: null,
              OR: [{ branchId: null }, { branchId }],
            },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'expenseCategories':
        return (
          await tx.expenseCategory.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'customers':
        return (
          await tx.customer.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'suppliers':
        return (
          await tx.supplier.findMany({
            where: { organizationId: orgId, deletedAt: null },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'inventory':
        return (
          await tx.inventory.findMany({
            where: { organizationId: orgId, branchId },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'purchases':
        return (
          await tx.purchase.findMany({
            where: {
              organizationId: orgId,
              branchId,
              deletedAt: null,
              status: { not: 'CANCELLED' },
            },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'cashSessions':
        return (
          await tx.cashSession.findMany({
            where: { organizationId: orgId, branchId, occurredAt: { gte: historyCutoff } },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'sales':
        return (
          await tx.sale.findMany({
            where: { organizationId: orgId, branchId, occurredAt: { gte: historyCutoff } },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
      case 'syncConflicts':
        return (
          await tx.syncConflict.findMany({
            where: {
              organizationId: orgId,
              status: 'OPEN',
              OR: [{ branchId: null }, { branchId }],
            },
            orderBy: { id: 'asc' },
            skip,
            take,
            select: { id: true },
          })
        ).map((r) => r.id);
    }
  }

  async bootstrapComplete(
    device: DeviceAuthContext,
    bootstrapId: string,
    counts: Record<string, number>,
  ): Promise<void> {
    await this.prisma.tenant(device.organizationId, async (tx) => {
      const session = await tx.bootstrapSession.findFirst({
        where: {
          id: bootstrapId,
          organizationId: device.organizationId,
          deviceId: device.deviceId,
        },
      });
      if (!session) throw notFound('Bootstrap session not found');
      if (session.expiresAt <= new Date()) {
        throw new ApiError(410, 'BOOTSTRAP_EXPIRED', 'Bootstrap session has expired');
      }
      const manifest = session.manifest as Record<string, number>;
      for (const [key, expected] of Object.entries(manifest)) {
        const reported = counts[key] ?? 0;
        if (reported < expected) {
          throw conflict('COUNT_MISMATCH', `Expected at least ${expected} ${key}, got ${reported}`);
        }
      }
      const now = new Date();
      await tx.bootstrapSession.update({
        where: { id: session.id },
        data: { completedAt: now },
      });
      await tx.deviceSyncState.updateMany({
        where: { organizationId: device.organizationId, deviceId: device.deviceId },
        data: {
          bootstrapStatus: 'READY',
          pulledSeq: session.snapshotCursor,
          updatedAt: now,
        },
      });
    });
  }

  // -------------------------------------------------------------------------
  // Quarantine Upload (ADR-37, API §9.2, Scenario AP)
  // -------------------------------------------------------------------------

  async quarantineUpload(
    input: {
      deviceId: string;
      nonce: string;
      signature: string;
      operations: unknown[];
    },
    ip: string,
  ) {
    if (input.operations.length === 0 || input.operations.length > 100) {
      throw new ApiError(413, 'BATCH_TOO_LARGE', 'Quarantine batch must contain 1..100 operations');
    }

    const nonceHash = sha256Hex(input.nonce);
    const now = new Date();

    // Consume nonce atomically even on failure (API §9.2).
    const authCheck = await this.prisma.platform(async (tx) => {
      const challenge = await tx.deviceChallenge.findUnique({ where: { nonceHash } });
      if (!challenge) return { ok: false as const, reason: 'BAD_SIGNATURE' as const };
      if (challenge.usedAt !== null)
        return { ok: false as const, reason: 'BAD_SIGNATURE' as const };

      // Mark used atomically first.
      const consumed = await tx.deviceChallenge.updateMany({
        where: { id: challenge.id, usedAt: null },
        data: { usedAt: now },
      });
      if (consumed.count !== 1) return { ok: false as const, reason: 'BAD_SIGNATURE' as const };

      if (
        challenge.deviceId !== input.deviceId ||
        challenge.purpose !== 'QUARANTINE' ||
        challenge.expiresAt <= now
      ) {
        return { ok: false as const, reason: 'BAD_SIGNATURE' as const };
      }

      const device = await tx.device.findUnique({ where: { id: challenge.deviceId } });
      if (!device || !isValidP256PublicJwk(device.publicKey)) {
        return { ok: false as const, reason: 'BAD_SIGNATURE' as const };
      }
      const digest = sha256Base64Url(canonicalJson(input.operations));
      const msg = deviceQuarantineSigningMessage(device.id, input.nonce, digest);
      if (
        !verifyDeviceSignature(
          device.publicKey as unknown as DevicePublicKeyJwk,
          msg,
          input.signature,
        )
      ) {
        return { ok: false as const, reason: 'BAD_SIGNATURE' as const };
      }
      if (device.status === 'ACTIVE') {
        return { ok: false as const, reason: 'DEVICE_ACTIVE' as const };
      }
      return { ok: true as const, device };
    });

    if (!authCheck.ok) {
      if (authCheck.reason === 'DEVICE_ACTIVE') {
        throw conflict('DEVICE_ACTIVE', 'Active devices must use normal sync push');
      }
      throw new ApiError(401, 'BAD_SIGNATURE', 'Device quarantine signature could not be verified');
    }

    const { device } = authCheck;
    return this.prisma.tenant(device.organizationId, async (tx) => {
      const backlog = await tx.quarantinedOperation.count({
        where: { organizationId: device.organizationId, deviceId: device.id, decision: 'PENDING' },
      });
      if (backlog >= QUARANTINE_BACKLOG_LIMIT) {
        throw new ApiError(429, 'QUARANTINE_FULL', 'Quarantine backlog limit reached');
      }

      const results: Array<{ opId: string; status: string }> = [];
      for (const rawOp of input.operations) {
        const parsed = operationEnvelopeSchema.safeParse(rawOp);
        const opId =
          typeof rawOp === 'object' &&
          rawOp !== null &&
          typeof (rawOp as { opId?: unknown }).opId === 'string'
            ? (rawOp as { opId: string }).opId
            : uuidv7();
        if (!parsed.success || parsed.data.branchId !== device.branchId) {
          results.push({ opId, status: 'INVALID' });
          continue;
        }
        const env = parsed.data;
        const pHash = payloadHashOf(env);
        const eHash = envelopeHashOf(env);

        // Already applied?
        const appliedOp = await tx.syncOperation.findUnique({
          where: { organizationId_opId: { organizationId: device.organizationId, opId: env.opId } },
        });
        if (appliedOp) {
          if (buffersEqual(appliedOp.payloadHash, pHash)) {
            results.push({ opId: env.opId, status: 'ALREADY_APPLIED' });
          } else {
            await this.audit.log(tx, {
              organizationId: device.organizationId,
              actorType: 'DEVICE',
              actorId: device.id,
              deviceId: device.id,
              action: 'quarantine.mismatch',
              entityType: 'quarantined_operation',
              entityId: env.opId,
              ip,
            });
            results.push({ opId: env.opId, status: 'MISMATCH' });
          }
          continue;
        }

        // Already quarantined?
        const existingQ = await tx.quarantinedOperation.findUnique({
          where: {
            organizationId_deviceId_opId: {
              organizationId: device.organizationId,
              deviceId: device.id,
              opId: env.opId,
            },
          },
        });
        if (existingQ) {
          if (!buffersEqual(existingQ.envelopeHash, eHash)) {
            await this.audit.log(tx, {
              organizationId: device.organizationId,
              actorType: 'DEVICE',
              actorId: device.id,
              deviceId: device.id,
              action: 'quarantine.mismatch',
              entityType: 'quarantined_operation',
              entityId: existingQ.id,
              ip,
            });
            results.push({ opId: env.opId, status: 'MISMATCH' });
          } else if (existingQ.decision === 'DISCARDED') {
            results.push({ opId: env.opId, status: 'DISCARDED' });
          } else {
            results.push({ opId: env.opId, status: 'ALREADY_QUARANTINED' });
          }
          continue;
        }

        await tx.quarantinedOperation.create({
          data: {
            id: uuidv7(),
            organizationId: device.organizationId,
            deviceId: device.id,
            branchId: device.branchId,
            opId: env.opId,
            deviceSeq: BigInt(env.deviceSeq),
            envelope: env as unknown as Prisma.InputJsonValue,
            envelopeHash: eHash,
            receivedVia: 'DEVICE',
            receivedIp: ip,
            decision: 'PENDING',
          },
        });
        results.push({ opId: env.opId, status: 'QUARANTINED' });
      }
      return { results };
    });
  }

  // -------------------------------------------------------------------------
  // Recovery import (API §9, Scenario AN)
  // -------------------------------------------------------------------------

  async recoveryImport(
    auth: AuthContext,
    input: {
      originDeviceId: string;
      operations: OperationEnvelope[];
      allowUnknownOrigin?: boolean | undefined;
    },
    ip: string,
  ) {
    const origin = await this.prisma.tenant(auth.organizationId, async (tx) =>
      tx.device.findFirst({
        where: { id: input.originDeviceId, organizationId: auth.organizationId },
      }),
    );
    if (!origin && !input.allowUnknownOrigin) {
      throw notFound('Origin device not found');
    }

    const sorted = [...input.operations].sort((a, b) => a.deviceSeq - b.deviceSeq);
    // Revoked origin goes to quarantine instead of applying directly (API §9, ADR-37).
    if (origin && origin.status === 'REVOKED') {
      return this.prisma.tenant(auth.organizationId, async (tx) => {
        const results: Array<{ opId: string; status: string }> = [];
        for (const env of sorted) {
          const eHash = envelopeHashOf(env);
          const appliedOp = await tx.syncOperation.findUnique({
            where: { organizationId_opId: { organizationId: auth.organizationId, opId: env.opId } },
          });
          if (appliedOp) {
            results.push({ opId: env.opId, status: 'DUPLICATE' });
            continue;
          }
          const existingQ = await tx.quarantinedOperation.findUnique({
            where: {
              organizationId_deviceId_opId: {
                organizationId: auth.organizationId,
                deviceId: origin.id,
                opId: env.opId,
              },
            },
          });
          if (!existingQ) {
            await tx.quarantinedOperation.create({
              data: {
                id: uuidv7(),
                organizationId: auth.organizationId,
                deviceId: origin.id,
                branchId: origin.branchId,
                opId: env.opId,
                deviceSeq: BigInt(env.deviceSeq),
                envelope: env as unknown as Prisma.InputJsonValue,
                envelopeHash: eHash,
                receivedVia: 'RECOVERY',
                receivedIp: ip,
                decision: 'PENDING',
              },
            });
          }
          results.push({ opId: env.opId, status: 'QUARANTINED' });
        }
        return { results };
      });
    }

    const targetDeviceId = origin?.id ?? input.originDeviceId;
    const batchId = uuidv7();
    const results: SyncOpResult[] = [];
    for (const op of sorted) {
      const res = await this.processSingleOperation({
        organizationId: auth.organizationId,
        branchId: origin?.branchId ?? op.branchId,
        deviceId: targetDeviceId,
        batchId,
        envelope: op,
      });
      results.push(res.result);
    }
    return { results };
  }

  // -------------------------------------------------------------------------
  // Conflicts review & resolution (CONFLICT_RESOLUTION §7, API §9)
  // -------------------------------------------------------------------------

  async listConflicts(auth: AuthContext, query: ListQuery & { status?: string | undefined }) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.syncConflict.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(query.status ? { status: query.status } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          branchId: r.branchId,
          opId: r.opId,
          deviceId: r.deviceId,
          type: r.type,
          severity: r.severity,
          entityType: r.entityType,
          entityId: r.entityId,
          details: r.details,
          status: r.status,
          resolution: r.resolution,
          resolvedBy: r.resolvedBy,
          resolvedAt: r.resolvedAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async resolveConflict(
    auth: AuthContext,
    id: string,
    input: { resolution: 'KEEP_SERVER' | 'APPLY_REFUSED' | 'ADJUSTED' | 'DISMISSED'; note: string },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const row = await tx.syncConflict.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!row) throw notFound('Conflict not found');
      if (row.status !== 'OPEN') {
        throw conflict('ALREADY_RESOLVED', 'This conflict has already been resolved');
      }

      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const nextStatus = input.resolution === 'DISMISSED' ? 'DISMISSED' : 'RESOLVED';
      const updated = await tx.syncConflict.update({
        where: { id: row.id },
        data: {
          status: nextStatus,
          resolution: { resolution: input.resolution, note: input.note } as Prisma.InputJsonValue,
          resolvedBy: auth.memberId,
          resolvedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'sync_conflict', entityId: row.id, branchId: row.branchId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'sync.conflict_resolve',
        entityType: 'sync_conflict',
        entityId: row.id,
        after: { resolution: input.resolution, note: input.note },
        ip,
      });
      return {
        id: updated.id,
        status: updated.status,
        resolution: updated.resolution,
        resolvedBy: updated.resolvedBy,
        resolvedAt: updated.resolvedAt?.toISOString() ?? null,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Quarantine review & decide (Scenario AQ, API §9)
  // -------------------------------------------------------------------------

  async listQuarantine(auth: AuthContext, query: ListQuery & { decision?: string | undefined }) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.quarantinedOperation.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(query.decision ? { decision: query.decision } : {}),
        },
        orderBy: [{ deviceId: 'asc' }, { deviceSeq: 'asc' }],
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          deviceId: r.deviceId,
          branchId: r.branchId,
          opId: r.opId,
          deviceSeq: Number(r.deviceSeq),
          envelope: r.envelope,
          receivedVia: r.receivedVia,
          decision: r.decision,
          decidedBy: r.decidedBy,
          decidedAt: r.decidedAt?.toISOString() ?? null,
          decisionReason: r.decisionReason,
          result: r.result,
          createdAt: r.createdAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async decideQuarantine(
    auth: AuthContext,
    id: string,
    input: { decision: 'APPLY' | 'DISCARD'; reason?: string | undefined },
    ip: string,
  ) {
    if (input.decision === 'DISCARD' && (!input.reason || input.reason.trim().length === 0)) {
      throw validationFailed([
        { path: 'reason', code: 'required', message: 'Reason is required to discard' },
      ]);
    }

    const target = await this.prisma.tenant(auth.organizationId, async (tx) =>
      tx.quarantinedOperation.findFirst({ where: { id, organizationId: auth.organizationId } }),
    );
    if (!target) throw notFound('Quarantined operation not found');

    const mappedDecision = input.decision === 'APPLY' ? 'APPLIED' : 'DISCARDED';
    if (target.decision === mappedDecision) {
      // Repeating the same decision is idempotent (API §9).
      return { id: target.id, opId: target.opId, decision: target.decision, result: target.result };
    }
    if (target.decision !== 'PENDING') {
      throw conflict('ALREADY_REVIEWED', 'This quarantined operation has already been decided');
    }

    if (input.decision === 'DISCARD') {
      return this.prisma.tenant(auth.organizationId, async (tx) => {
        const now = new Date();
        const updated = await tx.quarantinedOperation.update({
          where: { id: target.id },
          data: {
            decision: 'DISCARDED',
            decidedBy: auth.memberId,
            decidedAt: now,
            decisionReason: input.reason ?? null,
          },
        });
        await this.audit.log(tx, {
          organizationId: auth.organizationId,
          actorType: 'USER',
          actorId: auth.userId,
          action: 'quarantine.discard',
          entityType: 'quarantined_operation',
          entityId: target.id,
          after: { opId: target.opId, reason: input.reason },
          ip,
        });
        return { id: updated.id, opId: updated.opId, decision: updated.decision, result: null };
      });
    }

    // APPLY: run the normal handler. If BLOCKED (missing dependency), return 409 DEPENDENCY_PENDING!
    const parsed = operationEnvelopeSchema.safeParse(target.envelope);
    if (!parsed.success) {
      throw validationFailed([{ path: 'envelope', code: 'invalid', message: 'Invalid envelope' }]);
    }
    const batchId = uuidv7();
    const res = await this.processSingleOperation({
      organizationId: auth.organizationId,
      branchId: target.branchId,
      deviceId: target.deviceId,
      batchId,
      envelope: parsed.data,
    });
    if (res.result.status === 'BLOCKED') {
      throw conflict(
        'DEPENDENCY_PENDING',
        res.result.message ?? 'Referenced record is not applied yet',
      );
    }

    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const now = new Date();
      const updated = await tx.quarantinedOperation.update({
        where: { id: target.id },
        data: {
          decision: 'APPLIED',
          decidedBy: auth.memberId,
          decidedAt: now,
          decisionReason: input.reason ?? null,
          result: res.result as unknown as Prisma.InputJsonValue,
        },
      });
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'quarantine.apply',
        entityType: 'quarantined_operation',
        entityId: target.id,
        after: { opId: target.opId, status: res.result.status },
        ip,
      });
      return { id: updated.id, opId: updated.opId, decision: updated.decision, result: res.result };
    });
  }

  async decideQuarantineBatch(
    auth: AuthContext,
    input: { ids: string[]; decision: 'APPLY' | 'DISCARD'; reason?: string | undefined },
    ip: string,
  ) {
    if (input.decision === 'DISCARD' && (!input.reason || input.reason.trim().length === 0)) {
      throw validationFailed([
        { path: 'reason', code: 'required', message: 'Reason is required to discard' },
      ]);
    }
    const rows = await this.prisma.tenant(auth.organizationId, async (tx) =>
      tx.quarantinedOperation.findMany({
        where: { organizationId: auth.organizationId, id: { in: input.ids } },
        orderBy: [{ deviceSeq: 'asc' }],
      }),
    );
    const results: Array<{ id: string; opId: string; status: string; code?: string }> = [];
    for (const row of rows) {
      try {
        const res = await this.decideQuarantine(auth, row.id, input, ip);
        results.push({ id: row.id, opId: row.opId, status: res.decision });
      } catch (err) {
        if (err instanceof ApiError) {
          results.push({ id: row.id, opId: row.opId, status: 'ERROR', code: err.code });
        } else {
          throw err;
        }
      }
    }
    return { results };
  }
}
