/**
 * Core offline-first SyncEngine (SYNC_ENGINE.md, OFFLINE_ARCHITECTURE.md,
 * DEVICE_MANAGEMENT.md, CONFLICT_RESOLUTION.md).
 *
 * Invariants upheld:
 * - Never clears `syncOperations` automatically (Invariant 5).
 * - Never pulls while any outbox operation has an unknown outcome
 *   (`sentAt` set with status `PENDING` or `IN_FLIGHT`).
 * - Every pull page and its checkpoint are written in one Dexie transaction.
 * - Single-runner execution via Web Locks (`navigator.locks`) with in-process
 *   mutex fallback.
 */
import {
  getMeta,
  setMeta,
  uuidv7,
  type LocalRecord,
  type LocalTableName,
  type MetaKey,
  type PosDatabase,
} from '@pos/local-db';
import { chunkOperationsForUpload, selectPushBatch, toWireEnvelope } from './batch.js';
import { BootstrapRunner } from './bootstrap.js';
import {
  bytesToBase64,
  canonicalJson,
  decryptBackup,
  DEFAULT_BACKUP_PBKDF2_ITERATIONS,
  deviceQuarantineSigningMessage,
  deviceTokenSigningMessage,
  encryptBackup,
  sha256Base64Url,
  signDeviceMessage,
} from './crypto.js';
import { applyPullPageTransaction, resolveEntityTable } from './entity-map.js';
import { updateClockHighWaterMarkMs } from './freshness.js';
import {
  SYNC_STATUS,
  SyncTransportError,
  type BackupPayload,
  type DeviceIdentity,
  type EncryptedBackupFile,
  type OutboxOperationRecord,
  type PushOperationResult,
  type SerializedPendingUpload,
  type SyncStatus,
  type SyncStatusListener,
  type SyncStatusSnapshot,
  type SyncTransport,
} from './types.js';
import { computeBackoffMs } from './watermark.js';

const ACCESS_REMOVED_META_KEY = 'deviceAccessRemoved' as MetaKey;
const LAST_SYNCED_AT_META_KEY = 'lastSyncedAt' as MetaKey;
const NEEDS_REBOOTSTRAP_META_KEY = 'needsRebootstrap' as MetaKey;

const TOKEN_REFRESH_MARGIN_MS = 60_000;
const SYNC_FAILED_ERROR_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_ACKED_RETENTION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Tables that hold records created by outbox operations via `opId` (for backup export). */
const OP_INDEXED_TABLES: readonly LocalTableName[] = [
  'sales',
  'saleReturns',
  'refunds',
  'customerTransactions',
  'customerPayments',
  'supplierTransactions',
  'supplierPayments',
  'inventoryMovements',
  'stockAdjustments',
  'purchaseReceipts',
  'purchasePayments',
  'expenses',
  'cashMovements',
];

export interface SyncEngineOptions {
  readonly db: PosDatabase;
  readonly transport: SyncTransport;
  readonly identity: DeviceIdentity;
  readonly appVersion?: string;
  readonly now?: () => number;
  readonly rand?: () => number;
  readonly lockName?: string;
  readonly pullPageLimit?: number;
  readonly ackedRetentionDays?: number;
  readonly backupPbkdf2Iterations?: number;
  readonly skipServiceWorkerCheck?: boolean;
}

export interface SyncCycleSummary {
  readonly reachedServer: boolean;
  readonly pushedAcked: number;
  readonly pulledChanges: number;
  readonly quarantinedCount: number;
  readonly rebootstrapTriggered: boolean;
  readonly status: SyncStatusSnapshot;
}

interface CachedDeviceToken {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

class InProcessMutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class SyncEngine {
  private readonly db: PosDatabase;
  private readonly transport: SyncTransport;
  private readonly identity: DeviceIdentity;
  private readonly appVersion: string;
  private readonly now: () => number;
  private readonly rand: () => number;
  private readonly lockName: string;
  private readonly pullPageLimit: number;
  private readonly ackedRetentionDays: number;
  private readonly backupPbkdf2Iterations: number;
  private readonly skipServiceWorkerCheck: boolean;

  private readonly mutex = new InProcessMutex();
  private readonly listeners = new Set<SyncStatusListener>();

  private cachedToken: CachedDeviceToken | null = null;
  private isSyncing = false;
  private isOnline = true;
  private authRequired = false;
  private pullPaused = false;
  private upgradeRequired = false;
  private lastErrorCode: string | null = null;
  private lastErrorMessage: string | null = null;
  private firstConsecutiveErrorAtMs: number | null = null;
  private lastSnapshot: SyncStatusSnapshot | null = null;

  constructor(options: SyncEngineOptions) {
    this.db = options.db;
    this.transport = options.transport;
    this.identity = options.identity;
    this.appVersion = options.appVersion ?? '0.0.0';
    this.now = options.now ?? (() => Date.now());
    this.rand = options.rand ?? Math.random;
    this.lockName = options.lockName ?? `pos-sync-${options.identity.organizationId}`;
    this.pullPageLimit = options.pullPageLimit ?? 500;
    this.ackedRetentionDays = options.ackedRetentionDays ?? DEFAULT_ACKED_RETENTION_DAYS;
    this.backupPbkdf2Iterations =
      options.backupPbkdf2Iterations ?? DEFAULT_BACKUP_PBKDF2_ITERATIONS;
    this.skipServiceWorkerCheck = options.skipServiceWorkerCheck ?? true;
  }

  /** Subscribes to `SyncStatusSnapshot` updates. Returns an unsubscribe function. */
  subscribe(listener: SyncStatusListener): () => void {
    this.listeners.add(listener);
    if (this.lastSnapshot) {
      listener(this.lastSnapshot);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async emitStatus(): Promise<SyncStatusSnapshot> {
    const snapshot = await this.getStatus();
    this.lastSnapshot = snapshot;
    for (const listener of this.listeners) {
      listener(snapshot);
    }
    return snapshot;
  }

  /** Runs `fn` under Web Locks (`navigator.locks`) when available, else an in-process mutex. */
  private async withSingleRunner<T>(fn: () => Promise<T>): Promise<T> {
    if (
      typeof navigator !== 'undefined' &&
      navigator.locks &&
      typeof navigator.locks.request === 'function'
    ) {
      return navigator.locks.request(this.lockName, async () => this.mutex.run(fn));
    }
    return this.mutex.run(fn);
  }

  /**
   * App startup recovery (SYNC_ENGINE.md §3 & §8, Scenario Z):
   * resets `IN_FLIGHT` rows back to `PENDING` while preserving `sentAt` so the
   * engine knows their outcome is still unknown until resent.
   */
  async recoverInFlight(): Promise<number> {
    const nowIso = new Date(this.now()).toISOString();
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const targets = allOps.filter((op) => op.status === 'IN_FLIGHT');

    if (targets.length === 0) return 0;

    await this.db.transaction('rw', [this.db.syncOperations], async () => {
      for (const op of targets) {
        const recovered: OutboxOperationRecord = {
          ...op,
          status: 'PENDING',
          updatedAt: nowIso,
        };
        await this.db.syncOperations.put(recovered);
      }
    });
    await this.emitStatus();
    return targets.length;
  }

  /**
   * True if any outbox row has an unknown outcome (`sentAt` set with status
   * `PENDING` or `IN_FLIGHT`). Pull MUST NOT run while this is true
   * (SYNC_ENGINE.md §4 & §7 Rule 1).
   */
  async hasUnknownOutcomeOps(): Promise<boolean> {
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    return allOps.some(
      (op) => op.sentAt !== undefined && (op.status === 'PENDING' || op.status === 'IN_FLIGHT'),
    );
  }

  /** Resets backoff timers on `PENDING` operations (manual Sync Now / online reconnect). */
  async resetBackoff(): Promise<void> {
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const waiting = allOps.filter(
      (op) =>
        (op.status === 'PENDING' || op.status === 'BLOCKED') && op.nextAttemptAt !== undefined,
    );
    if (waiting.length === 0) return;

    await this.db.transaction('rw', [this.db.syncOperations], async () => {
      for (const op of waiting) {
        const copy: OutboxOperationRecord = { ...op };
        delete copy.nextAttemptAt;
        await this.db.syncOperations.put(copy);
      }
    });
  }

  /** Manual sync trigger: resets backoff and runs a full sync cycle. */
  async syncNow(): Promise<SyncCycleSummary> {
    await this.resetBackoff();
    return this.runCycle();
  }

  /** Runs a full reachability -> auth -> push -> pull -> uploads -> prune cycle. */
  async runCycle(): Promise<SyncCycleSummary> {
    return this.withSingleRunner(async () => this.executeCycle());
  }

  /** Runs resumable device bootstrap (delegates to `BootstrapRunner`). */
  async bootstrap(options: { readonly forceRestart?: boolean } = {}): Promise<void> {
    await this.withSingleRunner(async () => {
      const runner = this.createBootstrapRunner();
      await runner.run(options);
      await this.emitStatus();
    });
  }

  /** Sends a device heartbeat and persists the returned entitlement token. */
  async sendHeartbeat(): Promise<void> {
    await this.withSingleRunner(async () => {
      if (await this.isAccessRemoved()) return;
      const token = await this.ensureAccessToken();
      const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
      const pendingCount = allOps.filter(
        (op) => op.status === 'PENDING' || op.status === 'IN_FLIGHT' || op.status === 'BLOCKED',
      ).length;
      const rejectedCount = allOps.filter((op) => op.status === 'REJECTED').length;

      let usage = 0;
      let quota = 0;
      if (
        typeof navigator !== 'undefined' &&
        navigator.storage &&
        typeof navigator.storage.estimate === 'function'
      ) {
        try {
          const est = await navigator.storage.estimate();
          usage = est.usage ?? 0;
          quota = est.quota ?? 0;
        } catch {
          // Storage estimate is best-effort.
        }
      }

      const resp = await this.transport.heartbeat(token, {
        appVersion: this.appVersion,
        pendingCount,
        rejectedCount,
        storage: { usage, quota },
        deviceTime: new Date(this.now()).toISOString(),
      });
      await this.recordServerTime(resp.serverTime);
      await setMeta(this.db, 'entitlementToken', resp.entitlementToken);
    });
  }

  /**
   * Computes the user-visible sync status snapshot matching the exact priority
   * table in SYNC_ENGINE.md §10 (first match wins).
   */
  async getStatus(): Promise<SyncStatusSnapshot> {
    const [allOps, openConflicts, checkpoint, accessRemoved, lastSyncedAt, syncEpoch] =
      await Promise.all([
        this.db.syncOperations.toArray() as Promise<OutboxOperationRecord[]>,
        this.db.syncConflicts.where('status').equals('OPEN').count(),
        this.db.syncCheckpoints.get('changes'),
        this.isAccessRemoved(),
        this.getLastSyncedAt(),
        getMeta(this.db, 'syncEpoch'),
      ]);

    const pendingCount = allOps.filter(
      (op) => op.status === 'PENDING' || op.status === 'IN_FLIGHT' || op.status === 'BLOCKED',
    ).length;
    const rejectedCount = allOps.filter((op) => op.status === 'REJECTED').length;
    const quarantinedCount = allOps.filter((op) => op.status === 'QUARANTINED').length;

    const persistentOnlineError =
      this.isOnline &&
      this.firstConsecutiveErrorAtMs !== null &&
      this.now() - this.firstConsecutiveErrorAtMs >= SYNC_FAILED_ERROR_WINDOW_MS;

    let status: SyncStatus;
    if (accessRemoved) {
      status = SYNC_STATUS.ACCESS_REMOVED;
    } else if (this.authRequired) {
      status = SYNC_STATUS.AUTH_REQUIRED;
    } else if (rejectedCount > 0 || persistentOnlineError) {
      status = SYNC_STATUS.SYNC_FAILED;
    } else if (openConflicts > 0) {
      status = SYNC_STATUS.CONFLICT_DETECTED;
    } else if (!this.isOnline) {
      status = SYNC_STATUS.OFFLINE;
    } else if (this.isSyncing && (pendingCount > 0 || checkpoint === undefined)) {
      status = SYNC_STATUS.SYNCING;
    } else if (pendingCount > 0) {
      status = SYNC_STATUS.PENDING_CHANGES;
    } else if (checkpoint !== undefined && checkpoint.cursor !== null) {
      status = SYNC_STATUS.SYNCED;
    } else {
      status = SYNC_STATUS.ONLINE;
    }

    return {
      status,
      pendingCount,
      rejectedCount,
      quarantinedCount,
      openConflictCount: openConflicts,
      isSyncing: this.isSyncing,
      isOnline: this.isOnline,
      lastSyncedAt,
      lastErrorCode: this.lastErrorCode,
      lastErrorMessage: this.lastErrorMessage,
      pullPaused: this.pullPaused,
      upgradeRequired: this.upgradeRequired,
      accessRemoved,
      authRequired: this.authRequired,
      syncEpoch: syncEpoch ?? null,
    };
  }

  /**
   * Exports all unsynced operations, local records created by them, and pending
   * image blobs as a passphrase-encrypted backup file (OFFLINE_ARCHITECTURE §7).
   */
  async exportBackup(passphrase: string): Promise<EncryptedBackupFile> {
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const unsyncedOps = allOps
      .filter((op) => op.status !== 'ACKED')
      .sort((a, b) => a.deviceSeq - b.deviceSeq);
    const unsyncedOpIds = new Set(unsyncedOps.map((op) => op.opId));

    const records: Record<string, LocalRecord[]> = {};
    for (const tableName of OP_INDEXED_TABLES) {
      const table = this.db.table<LocalRecord, string>(tableName);
      const rows = await table.toArray();
      const matched = rows.filter(
        (row) =>
          (typeof row.opId === 'string' && unsyncedOpIds.has(row.opId)) || row.unconfirmed === 1,
      );
      if (matched.length > 0) {
        records[tableName] = matched;
      }
    }

    const uploads = await this.db.pendingUploads.toArray();
    const pendingUploads: SerializedPendingUpload[] = [];
    for (const upload of uploads) {
      const buffer = await upload.blob.arrayBuffer();
      pendingUploads.push({
        id: upload.id,
        productId: upload.productId,
        sha256: upload.sha256,
        contentType: upload.contentType,
        dataBase64: bytesToBase64(new Uint8Array(buffer)),
        width: upload.width,
        height: upload.height,
        sortOrder: upload.sortOrder,
      });
    }

    const payload: BackupPayload = {
      operations: unsyncedOps,
      records,
      pendingUploads,
    };

    return encryptBackup(payload, passphrase, {
      organizationId: this.identity.organizationId,
      deviceId: this.identity.deviceId,
      deviceCode: this.identity.deviceCode,
      exportedAt: new Date(this.now()).toISOString(),
      iterations: this.backupPbkdf2Iterations,
    });
  }

  /** Decrypts an encrypted backup file previously produced by `exportBackup`. */
  async decryptBackupFile(
    encrypted: EncryptedBackupFile,
    passphrase: string,
  ): Promise<BackupPayload> {
    return decryptBackup(encrypted, passphrase);
  }

  /**
   * Prunes ONLY `ACKED` operations older than `ackedRetentionDays` (30 days).
   * Never deletes pending, blocked, rejected, or quarantined rows (Invariant 5).
   */
  async pruneAckedOperations(retentionDays = this.ackedRetentionDays): Promise<number> {
    const cutoffMs = this.now() - retentionDays * MS_PER_DAY;
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const expiredIds: string[] = [];

    for (const op of allOps) {
      if (op.status !== 'ACKED') continue;
      const ackedMs = op.ackedAt ? Date.parse(op.ackedAt) : NaN;
      if (Number.isFinite(ackedMs) && ackedMs < cutoffMs) {
        expiredIds.push(op.opId);
      }
    }

    if (expiredIds.length > 0) {
      await this.db.syncOperations.bulkDelete(expiredIds);
    }
    return expiredIds.length;
  }

  // -------------------------------------------------------------------------
  // Internal cycle implementation
  // -------------------------------------------------------------------------

  private createBootstrapRunner(): BootstrapRunner {
    return new BootstrapRunner({
      db: this.db,
      transport: this.transport,
      getAccessToken: () => this.ensureAccessToken(),
      now: this.now,
      pullPageLimit: this.pullPageLimit,
      skipServiceWorkerCheck: this.skipServiceWorkerCheck,
    });
  }

  private async executeCycle(): Promise<SyncCycleSummary> {
    let pushedAcked = 0;
    let pulledChanges = 0;
    let quarantinedCount = 0;
    let rebootstrapTriggered = false;
    let reachedServer = false;

    this.isSyncing = true;
    await this.emitStatus();

    try {
      // Track clock high-water mark on every cycle.
      await updateClockHighWaterMarkMs(this.db, this.now());

      // 1. Reachability check (SYNC_ENGINE.md §3).
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.isOnline = false;
        return {
          reachedServer: false,
          pushedAcked,
          pulledChanges,
          quarantinedCount,
          rebootstrapTriggered,
          status: await this.emitStatus(),
        };
      }

      const ping = await this.transport.ping();
      if (!ping.reachable) {
        this.isOnline = false;
        return {
          reachedServer: false,
          pushedAcked,
          pulledChanges,
          quarantinedCount,
          rebootstrapTriggered,
          status: await this.emitStatus(),
        };
      }
      reachedServer = true;
      this.isOnline = true;
      if (ping.serverTime) {
        await this.recordServerTime(ping.serverTime);
      }

      // If device was already revoked, only attempt remaining quarantine upload.
      if (await this.isAccessRemoved()) {
        quarantinedCount = await this.uploadQuarantine();
        return {
          reachedServer,
          pushedAcked,
          pulledChanges,
          quarantinedCount,
          rebootstrapTriggered,
          status: await this.emitStatus(),
        };
      }

      // 2. Ensure valid device access token (Scenario AB).
      let token: string;
      try {
        token = await this.ensureAccessToken();
        this.authRequired = false;
      } catch (err) {
        if (this.isDeviceRevokedError(err)) {
          quarantinedCount = await this.handleDeviceRevoked();
          return {
            reachedServer,
            pushedAcked,
            pulledChanges,
            quarantinedCount,
            rebootstrapTriggered,
            status: await this.emitStatus(),
          };
        }
        if (err instanceof SyncTransportError && (err.status === 401 || err.status === 403)) {
          this.authRequired = true;
          this.recordCycleError(err.code, err.message);
        } else {
          this.recordCycleError(
            err instanceof SyncTransportError ? err.code : 'TOKEN_ERROR',
            err instanceof Error ? err.message : 'Failed to obtain device token',
          );
        }
        return {
          reachedServer,
          pushedAcked,
          pulledChanges,
          quarantinedCount,
          rebootstrapTriggered,
          status: await this.emitStatus(),
        };
      }

      // 3. Push loop.
      const pushResult = await this.runPushLoop(token);
      pushedAcked += pushResult.ackedCount;
      token = pushResult.token;
      if (pushResult.revoked) {
        quarantinedCount = await this.handleDeviceRevoked();
        return {
          reachedServer,
          pushedAcked,
          pulledChanges,
          quarantinedCount,
          rebootstrapTriggered,
          status: await this.emitStatus(),
        };
      }

      // 4. If a syncEpoch mismatch requested a re-bootstrap and queue is drained, re-bootstrap now.
      if ((await this.getNeedsRebootstrap()) && (await this.isQueueDrained())) {
        await this.performRebootstrap();
        rebootstrapTriggered = true;
      }

      // 5. Pull loop — ONLY if no op has an unknown outcome (SYNC_ENGINE.md §7 Rule 1).
      const unknownOutcome = await this.hasUnknownOutcomeOps();
      if (!unknownOutcome && !(await this.getNeedsRebootstrap()) && !pushResult.hadTransientError) {
        const pullResult = await this.runPullLoop(token);
        pulledChanges += pullResult.appliedCount;
        token = pullResult.token;

        if (pullResult.revoked) {
          quarantinedCount = await this.handleDeviceRevoked();
          return {
            reachedServer,
            pushedAcked,
            pulledChanges,
            quarantinedCount,
            rebootstrapTriggered,
            status: await this.emitStatus(),
          };
        }

        if (pullResult.epochChangedTo) {
          await this.handleSyncEpochMismatch(pullResult.epochChangedTo);
          const retryPush = await this.runPushLoop(token);
          pushedAcked += retryPush.ackedCount;
          token = retryPush.token;
          if (!retryPush.revoked && (await this.isQueueDrained())) {
            await this.performRebootstrap();
            rebootstrapTriggered = true;
          }
        } else if (pullResult.cursorExpired) {
          // SYNC_ENGINE.md §6 & §9: push first (already pushed above), then re-bootstrap.
          if (!(await this.hasUnknownOutcomeOps())) {
            await this.performRebootstrap();
            rebootstrapTriggered = true;
          }
        }

        if (!pullResult.hadError) {
          this.clearCycleError();
          await this.setLastSyncedAt(new Date(this.now()).toISOString());
        }
      }

      // 6. Pending product image uploads (after product op ACKED, never blocks selling).
      if (!(await this.isAccessRemoved()) && !this.authRequired) {
        await this.processPendingUploads(token);
      }

      // 7. Prune ACKED ops older than 30 days.
      await this.pruneAckedOperations();

      return {
        reachedServer,
        pushedAcked,
        pulledChanges,
        quarantinedCount,
        rebootstrapTriggered,
        status: await this.emitStatus(),
      };
    } finally {
      this.isSyncing = false;
      await this.emitStatus();
    }
  }

  private async ensureAccessToken(forceRefresh = false): Promise<string> {
    if (
      !forceRefresh &&
      this.cachedToken &&
      this.cachedToken.expiresAtMs - this.now() > TOKEN_REFRESH_MARGIN_MS
    ) {
      return this.cachedToken.accessToken;
    }

    const challenge = await this.transport.deviceChallenge({
      deviceId: this.identity.deviceId,
      purpose: 'TOKEN',
    });
    const message = deviceTokenSigningMessage(this.identity.deviceId, challenge.nonce);
    const signature = await signDeviceMessage(this.identity.privateKey, message);

    const tokenResp = await this.transport.deviceToken({
      deviceId: this.identity.deviceId,
      nonce: challenge.nonce,
      signature,
    });

    this.cachedToken = {
      accessToken: tokenResp.accessToken,
      expiresAtMs: this.now() + tokenResp.expiresIn * 1000,
    };

    await this.recordServerTime(tokenResp.serverTime);

    const currentEpoch = await getMeta(this.db, 'syncEpoch');
    if (tokenResp.syncEpoch) {
      if (currentEpoch && currentEpoch !== tokenResp.syncEpoch) {
        await this.handleSyncEpochMismatch(tokenResp.syncEpoch);
      } else if (!currentEpoch) {
        await setMeta(this.db, 'syncEpoch', tokenResp.syncEpoch);
      }
    }

    return tokenResp.accessToken;
  }

  private async runPushLoop(initialToken: string): Promise<{
    readonly token: string;
    readonly ackedCount: number;
    readonly revoked: boolean;
    readonly hadTransientError: boolean;
  }> {
    let token = initialToken;
    let ackedCount = 0;
    let hadTransientError = false;

    while (true) {
      const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
      const batch = selectPushBatch(allOps, { nowMs: this.now() });
      if (batch.length === 0) {
        break;
      }

      const sentIso = new Date(this.now()).toISOString();
      await this.db.transaction('rw', [this.db.syncOperations], async () => {
        for (const op of batch) {
          await this.db.syncOperations.put({
            ...op,
            status: 'IN_FLIGHT',
            sentAt: sentIso,
            updatedAt: sentIso,
          });
        }
      });

      const syncEpoch = (await getMeta(this.db, 'syncEpoch')) ?? '';
      const request = {
        batchId: uuidv7({ nowMs: this.now() }),
        syncEpoch,
        operations: batch.map(toWireEnvelope),
      };

      let response;
      try {
        response = await this.transport.push(token, request);
      } catch (err) {
        // Renew expired device token transparently once (Scenario AB).
        if (err instanceof SyncTransportError && err.status === 401) {
          this.cachedToken = null;
          try {
            token = await this.ensureAccessToken(true);
            response = await this.transport.push(token, request);
          } catch (retryErr) {
            if (this.isDeviceRevokedError(retryErr)) {
              await this.revertInFlightKeepingSentAt(batch);
              return { token, ackedCount, revoked: true, hadTransientError: false };
            }
            await this.revertInFlightWithBackoff(batch, retryErr);
            this.authRequired =
              retryErr instanceof SyncTransportError &&
              (retryErr.status === 401 || retryErr.status === 403);
            hadTransientError = true;
            break;
          }
        } else if (this.isDeviceRevokedError(err)) {
          await this.revertInFlightKeepingSentAt(batch);
          return { token, ackedCount, revoked: true, hadTransientError: false };
        } else {
          // Network drop / 5xx / 429: keep sentAt (unknown outcome) and back off!
          await this.revertInFlightWithBackoff(batch, err);
          hadTransientError = true;
          break;
        }
      }

      await this.recordServerTime(response.serverTime);

      const appliedBatch = await this.applyPushResults(batch, response.results);
      ackedCount += appliedBatch.ackedCount;

      const storedEpoch = await getMeta(this.db, 'syncEpoch');
      if (response.syncEpoch) {
        if (storedEpoch && storedEpoch !== response.syncEpoch) {
          const justAckedIds = new Set(
            response.results
              .filter(
                (r) =>
                  r.status === 'APPLIED' ||
                  r.status === 'APPLIED_WITH_CONFLICT' ||
                  r.status === 'DUPLICATE',
              )
              .map((r) => r.opId),
          );
          await this.handleSyncEpochMismatch(response.syncEpoch, justAckedIds);
          // Continue pushing resubmitted ACKED operations immediately (SYNC_ENGINE.md §8.1).
          continue;
        }
        if (!storedEpoch) {
          await setMeta(this.db, 'syncEpoch', response.syncEpoch);
        }
      }

      if (appliedBatch.stoppedOnRetry) {
        hadTransientError = true;
        break;
      }
    }

    return { token, ackedCount, revoked: false, hadTransientError };
  }

  private async revertInFlightKeepingSentAt(
    batch: readonly OutboxOperationRecord[],
  ): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    await this.db.transaction('rw', [this.db.syncOperations], async () => {
      for (const op of batch) {
        const current = (await this.db.syncOperations.get(op.opId)) as
          OutboxOperationRecord | undefined;
        if (!current || current.status !== 'IN_FLIGHT') continue;
        await this.db.syncOperations.put({
          ...current,
          status: 'PENDING',
          updatedAt: nowIso,
        });
      }
    });
  }

  private async revertInFlightWithBackoff(
    batch: readonly OutboxOperationRecord[],
    error: unknown,
  ): Promise<void> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const code = error instanceof SyncTransportError ? error.code : 'NETWORK_ERROR';
    const message = error instanceof Error ? error.message : 'Push failed';
    const retryAfterSec = error instanceof SyncTransportError ? error.retryAfterSec : undefined;

    this.recordCycleError(code, message);

    await this.db.transaction('rw', [this.db.syncOperations], async () => {
      for (const op of batch) {
        const current = (await this.db.syncOperations.get(op.opId)) as
          OutboxOperationRecord | undefined;
        if (!current || current.status !== 'IN_FLIGHT') continue;
        const nextAttemptCount = current.attemptCount + 1;
        const delayMs =
          retryAfterSec !== undefined
            ? retryAfterSec * 1000
            : computeBackoffMs(nextAttemptCount, this.rand);
        await this.db.syncOperations.put({
          ...current,
          status: 'PENDING',
          attemptCount: nextAttemptCount,
          nextAttemptAt: new Date(nowMs + delayMs).toISOString(),
          lastError: message,
          resultCode: code,
          updatedAt: nowIso,
        });
      }
    });
  }

  private async applyPushResults(
    batch: readonly OutboxOperationRecord[],
    results: readonly PushOperationResult[],
  ): Promise<{ readonly ackedCount: number; readonly stoppedOnRetry: boolean }> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const byOpId = new Map(results.map((r) => [r.opId, r]));

    let ackedCount = 0;
    let stoppedOnRetry = false;

    const txTables = [
      this.db.syncOperations,
      this.db.syncConflicts,
      this.db.inventoryMovements,
      this.db.customerTransactions,
      this.db.supplierTransactions,
    ];

    await this.db.transaction('rw', txTables, async () => {
      for (const sentOp of batch) {
        const current = (await this.db.syncOperations.get(sentOp.opId)) as
          OutboxOperationRecord | undefined;
        if (!current) continue;

        const res = byOpId.get(sentOp.opId);
        if (!res) {
          // Missing from response -> treat as NOT_PROCESSED (keep sentAt so outcome stays guarded).
          await this.db.syncOperations.put({
            ...current,
            status: 'PENDING',
            updatedAt: nowIso,
          });
          continue;
        }

        if (
          res.status === 'APPLIED' ||
          res.status === 'APPLIED_WITH_CONFLICT' ||
          res.status === 'DUPLICATE'
        ) {
          const updated: OutboxOperationRecord = {
            ...current,
            status: 'ACKED',
            ackedAt: nowIso,
            resultCode: res.status,
            updatedAt: nowIso,
          };
          delete updated.nextAttemptAt;
          delete updated.lastError;
          if (res.serverSeq !== undefined) {
            updated.serverSeq = res.serverSeq;
          }
          await this.db.syncOperations.put(updated);
          ackedCount += 1;

          // Stamp serverSeq on local ledger rows created by this op (watermark overlay).
          if (res.serverSeq !== undefined) {
            await this.stampLedgerServerSeq(current.opId, res.serverSeq);
          }

          if (res.conflicts && res.conflicts.length > 0) {
            for (const conflict of res.conflicts) {
              await this.db.syncConflicts.put({ ...conflict });
            }
          }
        } else if (res.status === 'BLOCKED') {
          const nextAttemptCount = current.attemptCount + 1;
          const delayMs = computeBackoffMs(nextAttemptCount, this.rand);
          const updated: OutboxOperationRecord = {
            ...current,
            status: 'BLOCKED',
            attemptCount: nextAttemptCount,
            nextAttemptAt: new Date(nowMs + delayMs).toISOString(),
            lastError: res.message ?? res.code ?? 'BLOCKED',
            resultCode: res.code ?? 'BLOCKED',
            updatedAt: nowIso,
          };
          // A server response resolves unknown outcome (SYNC_ENGINE.md §4).
          delete updated.sentAt;
          await this.db.syncOperations.put(updated);
        } else if (res.status === 'RETRY') {
          stoppedOnRetry = true;
          const nextAttemptCount = current.attemptCount + 1;
          const delayMs = computeBackoffMs(nextAttemptCount, this.rand);
          const updated: OutboxOperationRecord = {
            ...current,
            status: 'PENDING',
            attemptCount: nextAttemptCount,
            nextAttemptAt: new Date(nowMs + delayMs).toISOString(),
            lastError: res.message ?? res.code ?? 'RETRY',
            resultCode: res.code ?? 'RETRY',
            updatedAt: nowIso,
          };
          // RETRY means definitely not applied (SYNC_ENGINE.md §4).
          delete updated.sentAt;
          await this.db.syncOperations.put(updated);
          this.recordCycleError(res.code ?? 'RETRY', res.message ?? 'Temporary server error');
        } else if (res.status === 'NOT_PROCESSED') {
          const updated: OutboxOperationRecord = {
            ...current,
            status: 'PENDING',
            updatedAt: nowIso,
          };
          // NOT_PROCESSED means definitely not applied (SYNC_ENGINE.md §4).
          delete updated.sentAt;
          await this.db.syncOperations.put(updated);
        } else if (res.status === 'REJECTED') {
          const updated: OutboxOperationRecord = {
            ...current,
            status: 'REJECTED',
            lastError: res.message ?? res.code ?? 'REJECTED',
            resultCode: res.code ?? 'REJECTED',
            updatedAt: nowIso,
          };
          delete updated.sentAt;
          delete updated.nextAttemptAt;
          await this.db.syncOperations.put(updated);
        }
      }
    });

    return { ackedCount, stoppedOnRetry };
  }

  private async stampLedgerServerSeq(opId: string, serverSeq: number): Promise<void> {
    const invMovements = await this.db.inventoryMovements.where('opId').equals(opId).toArray();
    for (const mv of invMovements) {
      await this.db.inventoryMovements.update(String(mv.id), { serverSeq });
    }
    const custTxs = await this.db.customerTransactions.where('opId').equals(opId).toArray();
    for (const tx of custTxs) {
      await this.db.customerTransactions.update(String(tx.id), { serverSeq });
    }
    const suppTxs = await this.db.supplierTransactions.where('opId').equals(opId).toArray();
    for (const tx of suppTxs) {
      await this.db.supplierTransactions.update(String(tx.id), { serverSeq });
    }
  }

  private async runPullLoop(initialToken: string): Promise<{
    readonly token: string;
    readonly appliedCount: number;
    readonly revoked: boolean;
    readonly cursorExpired: boolean;
    readonly epochChangedTo: string | null;
    readonly hadError: boolean;
  }> {
    let token = initialToken;
    let appliedCount = 0;

    const checkpoint = await this.db.syncCheckpoints.get('changes');
    let cursor: number | null = checkpoint?.cursor ?? null;

    while (true) {
      let page;
      try {
        page = await this.transport.pull(token, { cursor, limit: this.pullPageLimit });
      } catch (err) {
        if (err instanceof SyncTransportError && err.status === 401) {
          this.cachedToken = null;
          try {
            token = await this.ensureAccessToken(true);
            page = await this.transport.pull(token, { cursor, limit: this.pullPageLimit });
          } catch (retryErr) {
            if (this.isDeviceRevokedError(retryErr)) {
              return {
                token,
                appliedCount,
                revoked: true,
                cursorExpired: false,
                epochChangedTo: null,
                hadError: true,
              };
            }
            this.recordCycleError(
              retryErr instanceof SyncTransportError ? retryErr.code : 'PULL_ERROR',
              retryErr instanceof Error ? retryErr.message : 'Pull failed',
            );
            return {
              token,
              appliedCount,
              revoked: false,
              cursorExpired: false,
              epochChangedTo: null,
              hadError: true,
            };
          }
        } else if (this.isDeviceRevokedError(err)) {
          return {
            token,
            appliedCount,
            revoked: true,
            cursorExpired: false,
            epochChangedTo: null,
            hadError: true,
          };
        } else if (
          err instanceof SyncTransportError &&
          err.status === 410 &&
          err.code === 'CURSOR_EXPIRED'
        ) {
          return {
            token,
            appliedCount,
            revoked: false,
            cursorExpired: true,
            epochChangedTo: null,
            hadError: false,
          };
        } else if (
          err instanceof SyncTransportError &&
          err.status === 402 &&
          err.code === 'PULL_PAUSED'
        ) {
          this.pullPaused = true;
          return {
            token,
            appliedCount,
            revoked: false,
            cursorExpired: false,
            epochChangedTo: null,
            hadError: false,
          };
        } else if (err instanceof SyncTransportError && err.status === 426) {
          this.upgradeRequired = true;
          return {
            token,
            appliedCount,
            revoked: false,
            cursorExpired: false,
            epochChangedTo: null,
            hadError: false,
          };
        } else {
          this.recordCycleError(
            err instanceof SyncTransportError ? err.code : 'PULL_ERROR',
            err instanceof Error ? err.message : 'Pull failed',
          );
          return {
            token,
            appliedCount,
            revoked: false,
            cursorExpired: false,
            epochChangedTo: null,
            hadError: true,
          };
        }
      }

      this.pullPaused = false;
      this.upgradeRequired = false;
      await this.recordServerTime(page.serverTime);

      const storedEpoch = await getMeta(this.db, 'syncEpoch');
      if (page.syncEpoch && storedEpoch && storedEpoch !== page.syncEpoch) {
        return {
          token,
          appliedCount,
          revoked: false,
          cursorExpired: false,
          epochChangedTo: page.syncEpoch,
          hadError: false,
        };
      }
      if (page.syncEpoch && !storedEpoch) {
        await setMeta(this.db, 'syncEpoch', page.syncEpoch);
      }

      const nowIso = new Date(this.now()).toISOString();
      const applied = await applyPullPageTransaction(this.db, page, nowIso);
      appliedCount += applied.appliedCount;

      cursor = page.nextCursor;
      if (!page.hasMore) {
        break;
      }
    }

    return {
      token,
      appliedCount,
      revoked: false,
      cursorExpired: false,
      epochChangedTo: null,
      hadError: false,
    };
  }

  /**
   * Handles server restore from backup (`syncEpoch` mismatch, SYNC_ENGINE §8.1,
   * Scenario AI): moves every retained `ACKED` op back to `PENDING`, marks
   * local ledger rows unconfirmed (clearing `serverSeq`), updates `syncEpoch`,
   * and marks `needsRebootstrap` so reference data is refreshed once the queue
   * drains.
   */
  private async handleSyncEpochMismatch(
    newEpoch: string,
    excludeOpIds?: ReadonlySet<string>,
  ): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    const txTables = [
      this.db.syncOperations,
      this.db.inventoryMovements,
      this.db.customerTransactions,
      this.db.supplierTransactions,
      this.db.meta,
    ];

    await this.db.transaction('rw', txTables, async () => {
      const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
      const resubmittedOpIds = new Set<string>();

      for (const op of allOps) {
        if (op.status !== 'ACKED') continue;
        if (excludeOpIds?.has(op.opId)) continue;
        const copy: OutboxOperationRecord = {
          ...op,
          status: 'PENDING',
          attemptCount: 0,
          updatedAt: nowIso,
        };
        delete copy.ackedAt;
        delete copy.serverSeq;
        delete copy.sentAt;
        delete copy.nextAttemptAt;
        delete copy.lastError;
        delete copy.resultCode;
        await this.db.syncOperations.put(copy);
        resubmittedOpIds.add(op.opId);
      }

      for (const opId of resubmittedOpIds) {
        const invRows = await this.db.inventoryMovements.where('opId').equals(opId).toArray();
        for (const row of invRows) {
          const next: LocalRecord = { ...row, unconfirmed: 1 };
          delete next.serverSeq;
          await this.db.inventoryMovements.put(next);
        }
        const custRows = await this.db.customerTransactions.where('opId').equals(opId).toArray();
        for (const row of custRows) {
          const next: LocalRecord = { ...row, unconfirmed: 1 };
          delete next.serverSeq;
          await this.db.customerTransactions.put(next);
        }
        const suppRows = await this.db.supplierTransactions.where('opId').equals(opId).toArray();
        for (const row of suppRows) {
          const next: LocalRecord = { ...row, unconfirmed: 1 };
          delete next.serverSeq;
          await this.db.supplierTransactions.put(next);
        }
      }

      await setMeta(this.db, 'syncEpoch', newEpoch);
      await this.db.meta.put({ key: NEEDS_REBOOTSTRAP_META_KEY, value: true });
    });
  }

  private async performRebootstrap(): Promise<void> {
    const runner = this.createBootstrapRunner();
    await runner.prepareRebootstrap();
    await runner.run({ forceRestart: true });
    await this.db.meta.delete(NEEDS_REBOOTSTRAP_META_KEY);
  }

  /**
   * Revocation / replacement handler (SYNC_ENGINE.md §8, DEVICE_MANAGEMENT.md §5,
   * API_SPECIFICATION.md §9.2, Scenario AC).
   */
  private async handleDeviceRevoked(): Promise<number> {
    this.cachedToken = null;
    this.authRequired = false;
    await this.db.meta.put({ key: ACCESS_REMOVED_META_KEY, value: true });
    const count = await this.uploadQuarantine();
    await this.emitStatus();
    return count;
  }

  private async uploadQuarantine(): Promise<number> {
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const unsynced = allOps
      .filter((op) => op.status !== 'ACKED' && op.status !== 'QUARANTINED')
      .sort((a, b) => a.deviceSeq - b.deviceSeq);
    if (unsynced.length === 0) return 0;

    const batches = chunkOperationsForUpload(unsynced);
    let processedCount = 0;

    for (const batch of batches) {
      let challenge;
      try {
        challenge = await this.transport.deviceChallenge({
          deviceId: this.identity.deviceId,
          purpose: 'QUARANTINE',
        });
      } catch {
        break;
      }

      const envelopes = batch.map(toWireEnvelope);
      const digest = await sha256Base64Url(canonicalJson(envelopes));
      const message = deviceQuarantineSigningMessage(
        this.identity.deviceId,
        challenge.nonce,
        digest,
      );
      const signature = await signDeviceMessage(this.identity.privateKey, message);

      let receiptResp;
      try {
        receiptResp = await this.transport.quarantineUpload({
          deviceId: this.identity.deviceId,
          nonce: challenge.nonce,
          signature,
          operations: envelopes,
        });
      } catch {
        // 429 QUARANTINE_FULL or network failure: keep rows locally for retry or export.
        break;
      }

      const nowIso = new Date(this.now()).toISOString();
      const byOpId = new Map(receiptResp.results.map((r) => [r.opId, r.status]));

      await this.db.transaction('rw', [this.db.syncOperations], async () => {
        for (const op of batch) {
          const status = byOpId.get(op.opId);
          if (!status) continue;
          const current = (await this.db.syncOperations.get(op.opId)) as
            OutboxOperationRecord | undefined;
          if (!current) continue;

          if (
            status === 'QUARANTINED' ||
            status === 'ALREADY_QUARANTINED' ||
            status === 'DISCARDED'
          ) {
            const next: OutboxOperationRecord = {
              ...current,
              status: 'QUARANTINED',
              resultCode: status,
              updatedAt: nowIso,
            };
            delete next.sentAt;
            delete next.nextAttemptAt;
            await this.db.syncOperations.put(next);
            processedCount += 1;
          } else if (status === 'ALREADY_APPLIED') {
            const next: OutboxOperationRecord = {
              ...current,
              status: 'ACKED',
              ackedAt: nowIso,
              resultCode: 'ALREADY_APPLIED',
              updatedAt: nowIso,
            };
            delete next.sentAt;
            delete next.nextAttemptAt;
            delete next.lastError;
            await this.db.syncOperations.put(next);
            processedCount += 1;
          } else {
            // MISMATCH or INVALID: keep status unchanged so user can export (API_SPEC §9.2).
            const next: OutboxOperationRecord = {
              ...current,
              resultCode: status,
              lastError: status,
              updatedAt: nowIso,
            };
            delete next.sentAt;
            await this.db.syncOperations.put(next);
          }
        }
      });
    }

    return processedCount;
  }

  /** Uploads pending product images after their product operation is `ACKED` (SYNC_ENGINE §9.1). */
  private async processPendingUploads(token: string): Promise<void> {
    const uploads = await this.db.pendingUploads.toArray();
    if (uploads.length === 0) return;

    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    const nowMs = this.now();

    for (const upload of uploads) {
      if (upload.nextAttemptAt) {
        const nextMs = Date.parse(upload.nextAttemptAt);
        if (Number.isFinite(nextMs) && nextMs > nowMs) {
          continue;
        }
      }
      // Permanent 422 failure waits for explicit user retry/removal.
      if (upload.lastError === 'UPLOAD_INVALID' && upload.nextAttemptAt === null) {
        continue;
      }

      // Wait until any product.create op for this productId is ACKED.
      const unackedCreate = allOps.some(
        (op) =>
          op.type === 'product.create' &&
          op.status !== 'ACKED' &&
          (op.entityId === upload.productId ||
            (typeof op.payload === 'object' &&
              op.payload !== null &&
              'product' in op.payload &&
              typeof (op.payload as { product?: { id?: unknown } }).product?.id === 'string' &&
              (op.payload as { product: { id: string } }).product.id === upload.productId)),
      );
      if (unackedCreate) {
        continue;
      }

      try {
        const attached = await this.transport.uploadProductImage(token, {
          productId: upload.productId,
          sha256: upload.sha256,
          contentType: upload.contentType,
          blob: upload.blob,
          width: upload.width,
          height: upload.height,
          sortOrder: upload.sortOrder,
        });
        await this.db.transaction(
          'rw',
          [this.db.pendingUploads, this.db.productImages],
          async () => {
            await this.db.productImages.put({
              ...attached,
              productId: upload.productId,
            });
            await this.db.pendingUploads.delete(upload.id);
          },
        );
      } catch (err) {
        if (err instanceof SyncTransportError && err.status === 422) {
          await this.db.pendingUploads.update(upload.id, {
            lastError: 'UPLOAD_INVALID',
            nextAttemptAt: null,
          });
        } else {
          const nextAttemptCount = upload.attemptCount + 1;
          const delayMs = computeBackoffMs(nextAttemptCount, this.rand);
          await this.db.pendingUploads.update(upload.id, {
            attemptCount: nextAttemptCount,
            nextAttemptAt: new Date(nowMs + delayMs).toISOString(),
            lastError: err instanceof SyncTransportError ? err.code : 'UPLOAD_FAILED',
          });
        }
      }
    }
  }

  private isDeviceRevokedError(err: unknown): boolean {
    return err instanceof SyncTransportError && err.status === 403 && err.code === 'DEVICE_REVOKED';
  }

  private recordCycleError(code: string, message: string): void {
    this.lastErrorCode = code;
    this.lastErrorMessage = message;
    if (this.firstConsecutiveErrorAtMs === null) {
      this.firstConsecutiveErrorAtMs = this.now();
    }
  }

  private clearCycleError(): void {
    this.lastErrorCode = null;
    this.lastErrorMessage = null;
    this.firstConsecutiveErrorAtMs = null;
  }

  private async recordServerTime(serverTimeIso: string): Promise<void> {
    const serverMs = Date.parse(serverTimeIso);
    if (Number.isFinite(serverMs)) {
      await setMeta(this.db, 'clockOffsetMs', serverMs - this.now());
    }
  }

  private async isAccessRemoved(): Promise<boolean> {
    const rec = await this.db.meta.get(ACCESS_REMOVED_META_KEY);
    return rec?.value === true;
  }

  private async getLastSyncedAt(): Promise<string | null> {
    const rec = await this.db.meta.get(LAST_SYNCED_AT_META_KEY);
    return typeof rec?.value === 'string' ? rec.value : null;
  }

  private async setLastSyncedAt(iso: string): Promise<void> {
    await this.db.meta.put({ key: LAST_SYNCED_AT_META_KEY, value: iso });
  }

  private async getNeedsRebootstrap(): Promise<boolean> {
    const rec = await this.db.meta.get(NEEDS_REBOOTSTRAP_META_KEY);
    return rec?.value === true;
  }

  private async isQueueDrained(): Promise<boolean> {
    const allOps = (await this.db.syncOperations.toArray()) as OutboxOperationRecord[];
    return !allOps.some((op) => op.status === 'PENDING' || op.status === 'IN_FLIGHT');
  }
}

export { resolveEntityTable };
