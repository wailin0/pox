/**
 * Resumable paged device bootstrap (OFFLINE_ARCHITECTURE.md §4,
 * SYNC_ENGINE.md §9, API_SPECIFICATION.md §9).
 *
 * State machine: `NOT_STARTED -> IN_PROGRESS -> VERIFYING -> READY`.
 * Never clears `syncOperations` or records belonging to unresolved operations.
 */
import { getMeta, setMeta, type LocalRecord, type MetaKey, type PosDatabase } from '@pos/local-db';
import {
  applyPullPageTransaction,
  CANONICAL_BOOTSTRAP_TABLE_ORDER,
  normalizePulledRecord,
  resolveEntityTable,
  type SyncableTableName,
} from './entity-map.js';
import type { BootstrapManifest, OutboxOperationRecord, SyncTransport } from './types.js';

const BOOTSTRAP_PROGRESS_META_KEY = 'bootstrapProgress' as MetaKey;
const BOOTSTRAP_VERIFY_PROBE_KEY = 'bootstrapVerifyProbe' as MetaKey;

export interface BootstrapProgress {
  readonly bootstrapId: string;
  readonly snapshotCursor: number;
  readonly syncEpoch?: string;
  readonly manifest: BootstrapManifest;
  readonly entityOrder: readonly string[];
  readonly currentEntityIndex: number;
  readonly nextPageToken: string | null;
  readonly counts: Record<string, number>;
  readonly pullCursor: number;
  readonly catchUpComplete: boolean;
  readonly tombstonesByTable: Record<string, number>;
}

export interface BootstrapRunnerOptions {
  readonly db: PosDatabase;
  readonly transport: SyncTransport;
  readonly getAccessToken: () => Promise<string>;
  readonly now?: () => number;
  readonly pullPageLimit?: number;
  readonly skipServiceWorkerCheck?: boolean;
  readonly onProgress?: (progress: BootstrapProgress) => void;
}

export interface BootstrapResult {
  readonly bootstrapId: string;
  readonly snapshotCursor: number;
  readonly finalCursor: number;
  readonly counts: Readonly<Record<string, number>>;
}

export class BootstrapVerificationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'BootstrapVerificationError';
    this.code = code;
  }
}

function orderManifestEntities(manifest: BootstrapManifest): string[] {
  const keys = Object.keys(manifest);
  const rankMap = new Map<SyncableTableName, number>();
  CANONICAL_BOOTSTRAP_TABLE_ORDER.forEach((table, idx) => rankMap.set(table, idx));

  return [...keys].sort((a, b) => {
    const tableA = resolveEntityTable(a);
    const tableB = resolveEntityTable(b);
    const rankA = tableA
      ? (rankMap.get(tableA) ?? Number.MAX_SAFE_INTEGER)
      : Number.MAX_SAFE_INTEGER;
    const rankB = tableB
      ? (rankMap.get(tableB) ?? Number.MAX_SAFE_INTEGER)
      : Number.MAX_SAFE_INTEGER;
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b);
  });
}

export class BootstrapRunner {
  private readonly db: PosDatabase;
  private readonly transport: SyncTransport;
  private readonly getAccessToken: () => Promise<string>;
  private readonly now: () => number;
  private readonly pullPageLimit: number;
  private readonly skipServiceWorkerCheck: boolean;
  private readonly onProgress?: (progress: BootstrapProgress) => void;

  constructor(options: BootstrapRunnerOptions) {
    this.db = options.db;
    this.transport = options.transport;
    this.getAccessToken = options.getAccessToken;
    this.now = options.now ?? (() => Date.now());
    this.pullPageLimit = options.pullPageLimit ?? 500;
    this.skipServiceWorkerCheck = options.skipServiceWorkerCheck ?? false;
    if (options.onProgress !== undefined) {
      this.onProgress = options.onProgress;
    }
  }

  private async loadProgress(): Promise<BootstrapProgress | null> {
    const record = await this.db.meta.get(BOOTSTRAP_PROGRESS_META_KEY);
    if (!record || typeof record.value !== 'object' || record.value === null) {
      return null;
    }
    return record.value as BootstrapProgress;
  }

  /**
   * Clears reference and projection rows before a re-bootstrap while preserving
   * `syncOperations` and any local rows tied to unresolved operations or
   * unconfirmed ledger entries (SYNC_ENGINE.md §9, Invariant 5).
   */
  async prepareRebootstrap(): Promise<void> {
    const ops = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const unresolvedOpIds = new Set<string>();
    const unresolvedEntityIds = new Set<string>();
    for (const op of ops) {
      if (op.status !== 'ACKED') {
        unresolvedOpIds.add(op.opId);
        if (op.entityId) unresolvedEntityIds.add(op.entityId);
      }
    }

    const tablesToClean = CANONICAL_BOOTSTRAP_TABLE_ORDER.map((name) => this.db.table(name));
    await this.db.transaction(
      'rw',
      [...tablesToClean, this.db.meta, this.db.syncCheckpoints],
      async () => {
        for (const tableName of CANONICAL_BOOTSTRAP_TABLE_ORDER) {
          const table = this.db.table<LocalRecord, string>(tableName);
          const rows = await table.toArray();
          const idsToDelete: string[] = [];
          for (const row of rows) {
            const rowId = typeof row.id === 'string' ? row.id : '';
            const rowOpId = typeof row.opId === 'string' ? row.opId : '';
            const isUnconfirmed = row.unconfirmed === 1;
            if (
              !isUnconfirmed &&
              !(rowOpId && unresolvedOpIds.has(rowOpId)) &&
              !(rowId && unresolvedEntityIds.has(rowId))
            ) {
              if (rowId) idsToDelete.push(rowId);
            }
          }
          if (idsToDelete.length > 0) {
            await table.bulkDelete(idsToDelete);
          }
        }
        await this.db.syncCheckpoints.delete('changes');
        await this.db.meta.delete(BOOTSTRAP_PROGRESS_META_KEY);
        await setMeta(this.db, 'bootstrapState', 'NOT_STARTED');
      },
    );
  }

  async run(options: { readonly forceRestart?: boolean } = {}): Promise<BootstrapResult> {
    const token = await this.getAccessToken();
    const state = await getMeta(this.db, 'bootstrapState');
    let progress = options.forceRestart ? null : await this.loadProgress();

    if (options.forceRestart || !progress || state === 'NOT_STARTED' || state === undefined) {
      const started = await this.transport.bootstrapStart(token);
      const entityOrder = orderManifestEntities(started.manifest);
      const initialCounts: Record<string, number> = {};
      for (const entity of entityOrder) {
        initialCounts[entity] = 0;
      }

      progress = {
        bootstrapId: started.bootstrapId,
        snapshotCursor: started.snapshotCursor,
        ...(started.syncEpoch !== undefined ? { syncEpoch: started.syncEpoch } : {}),
        manifest: started.manifest,
        entityOrder,
        currentEntityIndex: 0,
        nextPageToken: null,
        counts: initialCounts,
        pullCursor: started.snapshotCursor,
        catchUpComplete: false,
        tombstonesByTable: {},
      };

      await this.db.transaction('rw', [this.db.meta], async () => {
        await setMeta(this.db, 'bootstrapState', 'IN_PROGRESS');
        if (started.syncEpoch !== undefined) {
          await setMeta(this.db, 'syncEpoch', started.syncEpoch);
        }
        await this.db.meta.put({ key: BOOTSTRAP_PROGRESS_META_KEY, value: progress });
      });
      this.onProgress?.(progress);
    }

    // 1. Download all manifest entity pages (resumable, one tx per page + progress).
    while (progress.currentEntityIndex < progress.entityOrder.length) {
      const entity = progress.entityOrder[progress.currentEntityIndex];
      if (!entity) break;
      const pageToken = progress.nextPageToken;
      const page = await this.transport.bootstrapPage(token, {
        bootstrapId: progress.bootstrapId,
        entity,
        pageToken,
      });

      const tableName = resolveEntityTable(entity);
      const updatedCounts: Record<string, number> = {
        ...progress.counts,
        [entity]: (progress.counts[entity] ?? 0) + page.items.length,
      };
      const finishedEntity = page.nextPageToken === null;
      const nextProgress: BootstrapProgress = {
        ...progress,
        counts: updatedCounts,
        currentEntityIndex: finishedEntity
          ? progress.currentEntityIndex + 1
          : progress.currentEntityIndex,
        nextPageToken: page.nextPageToken,
      };

      if (tableName) {
        const targetTable = this.db.table<LocalRecord, string>(tableName);
        await this.db.transaction('rw', [targetTable, this.db.meta], async () => {
          for (const rawItem of page.items) {
            const id = typeof rawItem.id === 'string' ? rawItem.id : '';
            if (!id) continue;
            const existing = await targetTable.get(id);
            const incomingSeq = typeof rawItem.lastSeq === 'number' ? rawItem.lastSeq : undefined;
            if (
              existing &&
              typeof existing.lastSeq === 'number' &&
              incomingSeq !== undefined &&
              incomingSeq < existing.lastSeq
            ) {
              continue;
            }
            const normalized = normalizePulledRecord(tableName, rawItem, id, incomingSeq);
            await targetTable.put(normalized);
          }
          await this.db.meta.put({ key: BOOTSTRAP_PROGRESS_META_KEY, value: nextProgress });
        });
      } else {
        await this.db.meta.put({ key: BOOTSTRAP_PROGRESS_META_KEY, value: nextProgress });
      }

      progress = nextProgress;
      this.onProgress?.(progress);
    }

    // 2. Catch-up pull from snapshotCursor until current.
    while (!progress.catchUpComplete) {
      const pullPage = await this.transport.pull(token, {
        cursor: progress.pullCursor,
        limit: this.pullPageLimit,
      });
      const nowIso = new Date(this.now()).toISOString();
      const applied = await applyPullPageTransaction(this.db, pullPage, nowIso);

      const mergedTombstones: Record<string, number> = { ...progress.tombstonesByTable };
      for (const [table, count] of Object.entries(applied.deletedByTable)) {
        mergedTombstones[table] = (mergedTombstones[table] ?? 0) + count;
      }

      const nextProgress: BootstrapProgress = {
        ...progress,
        pullCursor: pullPage.nextCursor,
        catchUpComplete: !pullPage.hasMore,
        tombstonesByTable: mergedTombstones,
      };
      await this.db.transaction('rw', [this.db.meta], async () => {
        if (pullPage.syncEpoch) {
          await setMeta(this.db, 'syncEpoch', pullPage.syncEpoch);
        }
        await this.db.meta.put({ key: BOOTSTRAP_PROGRESS_META_KEY, value: nextProgress });
      });
      progress = nextProgress;
      this.onProgress?.(progress);
    }

    // 3. Verification (OFFLINE_ARCHITECTURE.md §4).
    await setMeta(this.db, 'bootstrapState', 'VERIFYING');
    await this.verifyBootstrap(progress);

    // 4. Notify server & transition to READY.
    await this.transport.bootstrapComplete(token, {
      bootstrapId: progress.bootstrapId,
      counts: progress.counts,
    });

    await this.db.transaction('rw', [this.db.meta], async () => {
      await setMeta(this.db, 'bootstrapState', 'READY');
      await this.db.meta.delete(BOOTSTRAP_PROGRESS_META_KEY);
    });

    return {
      bootstrapId: progress.bootstrapId,
      snapshotCursor: progress.snapshotCursor,
      finalCursor: progress.pullCursor,
      counts: progress.counts,
    };
  }

  private async verifyBootstrap(progress: BootstrapProgress): Promise<void> {
    // 3a. Manifest counts (allowing for tombstones applied during catch-up pull).
    for (const [entity, expectedCount] of Object.entries(progress.manifest)) {
      const tableName = resolveEntityTable(entity);
      if (!tableName) continue;
      const tombstones = progress.tombstonesByTable[tableName] ?? 0;
      const minExpected = Math.max(0, expectedCount - tombstones);
      const actualCount = await this.db.table(tableName).count();
      if (actualCount < minExpected) {
        throw new BootstrapVerificationError(
          'COUNT_MISMATCH',
          `Bootstrap verification failed for ${entity}: expected at least ${minExpected}, found ${actualCount}`,
        );
      }
    }

    // 3b. Referential checks: every variant has a product.
    const products = await this.db.products.toArray();
    const productIds = new Set(products.map((p) => String(p.id)));
    const variants = await this.db.productVariants.toArray();
    const variantIds = new Set(variants.map((v) => String(v.id)));
    for (const variant of variants) {
      if (typeof variant.productId !== 'string' || !productIds.has(variant.productId)) {
        throw new BootstrapVerificationError(
          'REFERENTIAL_INTEGRITY',
          `Variant ${String(variant.id)} references missing product ${String(variant.productId)}`,
        );
      }
    }

    // 3c. Referential checks: every price has a variant and product unit.
    const productUnits = await this.db.productUnits.toArray();
    const unitIds = new Set(productUnits.map((u) => String(u.id)));
    const prices = await this.db.productPrices.toArray();
    for (const price of prices) {
      if (typeof price.variantId !== 'string' || !variantIds.has(price.variantId)) {
        throw new BootstrapVerificationError(
          'REFERENTIAL_INTEGRITY',
          `Price ${String(price.id)} references missing variant ${String(price.variantId)}`,
        );
      }
      if (typeof price.productUnitId !== 'string' || !unitIds.has(price.productUnitId)) {
        throw new BootstrapVerificationError(
          'REFERENTIAL_INTEGRITY',
          `Price ${String(price.id)} references missing productUnit ${String(price.productUnitId)}`,
        );
      }
    }

    // 3d. Every active member has a PIN verifier.
    const members = await this.db.members.toArray();
    for (const member of members) {
      const isActive = member.status === 'ACTIVE' || member.isActive === true;
      if (isActive && (typeof member.pinVerifier !== 'string' || member.pinVerifier.length === 0)) {
        throw new BootstrapVerificationError(
          'MISSING_PIN_VERIFIER',
          `Active member ${String(member.id)} is missing a PIN verifier`,
        );
      }
    }

    // 3e. Test read and write to IndexedDB.
    const probeValue = `probe-${this.now()}`;
    await this.db.meta.put({ key: BOOTSTRAP_VERIFY_PROBE_KEY, value: probeValue });
    const readBack = await this.db.meta.get(BOOTSTRAP_VERIFY_PROBE_KEY);
    await this.db.meta.delete(BOOTSTRAP_VERIFY_PROBE_KEY);
    if (readBack?.value !== probeValue) {
      throw new BootstrapVerificationError(
        'STORAGE_PROBE_FAILED',
        'Bootstrap storage read/write probe failed',
      );
    }

    // 3f. App shell precache check when running in a browser with service workers.
    if (
      !this.skipServiceWorkerCheck &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      navigator.serviceWorker?.ready
    ) {
      await navigator.serviceWorker.ready;
    }
  }
}
