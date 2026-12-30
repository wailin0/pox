/**
 * Browser runtime coordinator for `@pos/web`:
 * - Manages the active `PosDatabase` (`pos-{orgId}`), `SyncEngine`, and `PosApiClient`.
 * - Handles device registration, resumable bootstrap with progress reporting,
 *   online/offline sync triggers, encrypted backup export, and demo mode.
 */
import { PosDatabase, getMeta, setMeta, uuidv7 } from '@pos/local-db';
import {
  BootstrapRunner,
  FetchSyncTransport,
  SyncEngine,
  decryptBackup,
  generateDeviceKeyPair,
  type BootstrapProgress,
  type DeviceIdentity,
  type EncryptedBackupFile,
} from '@pos/sync-engine';
import type { AppSyncSnapshot, BootstrapProgressView, WorkspaceMeta } from '../types/pos';
import {
  PosApiClient,
  type AuthUserSession,
  type LoginInput,
  type RegisterOrgInput,
} from './api-client';
import {
  getOutboxCounts,
  getWorkspaceMeta,
  seedDemoOfflineWorkspace,
  type DemoWorkspaceCredentials,
} from './pos-service';

const ACTIVE_ORG_STORAGE_KEY = 'pos.activeOrgId';
const APP_VERSION = '0.1.0';
const SYNC_INTERVAL_MS = 30_000;

export const INITIAL_SYNC_SNAPSHOT: AppSyncSnapshot = {
  status: 'OFFLINE',
  pendingCount: 0,
  rejectedCount: 0,
  quarantinedCount: 0,
  openConflictCount: 0,
  isSyncing: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : false,
  lastSyncedAt: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  pullPaused: false,
  upgradeRequired: false,
  accessRemoved: false,
  authRequired: false,
  syncEpoch: null,
};

class PosRuntime {
  readonly api = new PosApiClient('');
  private db: PosDatabase | null = null;
  private engine: SyncEngine | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private unsubEngine: (() => void) | null = null;
  private syncListeners = new Set<(snapshot: AppSyncSnapshot) => void>();
  private lastSnapshot: AppSyncSnapshot = INITIAL_SYNC_SNAPSHOT;

  getDb(): PosDatabase | null {
    return this.db;
  }

  getEngine(): SyncEngine | null {
    return this.engine;
  }

  subscribeSync(listener: (snapshot: AppSyncSnapshot) => void): () => void {
    this.syncListeners.add(listener);
    listener(this.lastSnapshot);
    return () => {
      this.syncListeners.delete(listener);
    };
  }

  private emitSync(snapshot: AppSyncSnapshot): void {
    this.lastSnapshot = snapshot;
    for (const listener of this.syncListeners) {
      listener(snapshot);
    }
  }

  /** Opens an existing local workspace from `localStorage`, if present and READY. */
  async restoreWorkspace(): Promise<WorkspaceMeta | null> {
    if (typeof window === 'undefined') return null;
    const savedOrgId = window.localStorage.getItem(ACTIVE_ORG_STORAGE_KEY);
    if (!savedOrgId) return null;

    const db = new PosDatabase(savedOrgId);
    await db.open();
    const bootstrapState = await getMeta(db, 'bootstrapState');
    const meta = await getWorkspaceMeta(db);
    if (!meta || bootstrapState !== 'READY') {
      await db.close();
      return null;
    }

    await this.attachDatabase(db, meta);
    return meta;
  }

  /** Launches instant local demo mode with Myanmar retail sample catalog. */
  async launchDemoWorkspace(): Promise<{
    readonly meta: WorkspaceMeta;
    readonly credentials: DemoWorkspaceCredentials;
  }> {
    await this.teardown();
    const demoOrgKey = 'demo-shwe-mingalar';
    const db = new PosDatabase(demoOrgKey);
    await db.open();

    let meta = await getWorkspaceMeta(db);
    let credentials: DemoWorkspaceCredentials;
    if (!meta) {
      credentials = await seedDemoOfflineWorkspace(db);
      meta = (await getWorkspaceMeta(db))!;
    } else {
      const members = await db.members.toArray();
      const owner = members.find((m) => m.roleName === 'OWNER');
      const cashier = members.find((m) => m.roleName === 'CASHIER');
      credentials = {
        organizationId: meta.organizationId,
        branchId: meta.branchId,
        deviceId: meta.deviceId,
        ownerMemberId: typeof owner?.id === 'string' ? owner.id : '',
        ownerPin: '123456',
        cashierMemberId: typeof cashier?.id === 'string' ? cashier.id : '',
        cashierPin: '111111',
      };
    }

    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, demoOrgKey);
    }
    await this.attachDatabase(db, meta);
    return { meta, credentials };
  }

  /** Registers a new shop account online. */
  async registerOrganization(input: RegisterOrgInput): Promise<AuthUserSession> {
    return this.api.register(input);
  }

  /** Signs in an existing owner/manager online to register a device. */
  async loginUser(input: LoginInput): Promise<AuthUserSession> {
    return this.api.login(input);
  }

  /**
   * Registers this browser as a POS device, runs resumable paged bootstrap
   * with live progress reporting, and logs out the web user session per
   * OFFLINE_ARCHITECTURE §4.
   */
  async registerDeviceAndBootstrap(
    input: {
      readonly organizationId: string;
      readonly organizationName: string;
      readonly branchId: string;
      readonly branchName: string;
      readonly branchCode: string;
      readonly deviceName: string;
      readonly replacesDeviceId?: string;
    },
    onProgress: (view: BootstrapProgressView) => void,
  ): Promise<WorkspaceMeta> {
    await this.teardown();

    onProgress({
      state: 'IN_PROGRESS',
      currentStep: 'Generating device cryptographic key…',
      percent: 5,
      totalRecords: 0,
      downloadedRecords: 0,
    });

    const installationId = uuidv7();
    const keyPair = await generateDeviceKeyPair();

    onProgress({
      state: 'IN_PROGRESS',
      currentStep: 'Registering device with server…',
      percent: 12,
      totalRecords: 0,
      downloadedRecords: 0,
    });

    const registered = await this.api.registerDevice({
      branchId: input.branchId,
      name: input.deviceName,
      installationId,
      publicKey: keyPair.publicKeyJwk,
      appVersion: APP_VERSION,
      ...(input.replacesDeviceId ? { replacesDeviceId: input.replacesDeviceId } : {}),
    });

    // Request persistent browser storage (best-effort)
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.persist === 'function'
    ) {
      try {
        await navigator.storage.persist();
      } catch {
        // Browser may refuse; non-fatal.
      }
    }

    const db = new PosDatabase(registered.organizationId);
    await db.open();

    await db.transaction(
      'rw',
      [db.meta, db.deviceKeys, db.organizations, db.branches],
      async () => {
        await setMeta(db, 'deviceId', registered.deviceId);
        await setMeta(db, 'branchId', registered.branchId);
        await setMeta(db, 'deviceCode', registered.deviceCode);
        await setMeta(db, 'nextDeviceSeq', 1);
        await setMeta(db, 'receiptCounters', {});
        await setMeta(db, 'bootstrapState', 'NOT_STARTED');
        await setMeta(db, 'syncEpoch', registered.syncEpoch);
        await setMeta(db, 'clockOffsetMs', 0);

        await db.deviceKeys.put({
          id: 'primary',
          deviceId: registered.deviceId,
          installationId,
          privateKey: keyPair.privateKey,
          publicKeyJwk: keyPair.publicKeyJwk,
        });

        await db.organizations.put({
          id: registered.organizationId,
          name: input.organizationName,
          currencyCode: 'MMK',
          currencyExponent: 0,
        });

        await db.branches.put({
          id: registered.branchId,
          organizationId: registered.organizationId,
          name: input.branchName,
          code: input.branchCode,
          timeZone: 'Asia/Yangon',
        });
      },
    );

    const transport = new FetchSyncTransport({ baseUrl: '' });
    const identity: DeviceIdentity = {
      organizationId: registered.organizationId,
      deviceId: registered.deviceId,
      branchId: registered.branchId,
      deviceCode: registered.deviceCode,
      privateKey: keyPair.privateKey,
      publicKeyJwk: keyPair.publicKeyJwk,
      installationId,
    };

    const tempEngine = new SyncEngine({
      db,
      transport,
      identity,
      appVersion: APP_VERSION,
      skipServiceWorkerCheck: true,
    });

    const runner = new BootstrapRunner({
      db,
      transport,
      getAccessToken: async () => {
        const challenge = await transport.deviceChallenge({
          deviceId: registered.deviceId,
          purpose: 'TOKEN',
        });
        const { deviceTokenSigningMessage, signDeviceMessage } = await import('@pos/sync-engine');
        const sig = await signDeviceMessage(
          keyPair.privateKey,
          deviceTokenSigningMessage(registered.deviceId, challenge.nonce),
        );
        const tokenResp = await transport.deviceToken({
          deviceId: registered.deviceId,
          nonce: challenge.nonce,
          signature: sig,
        });
        return tokenResp.accessToken;
      },
      skipServiceWorkerCheck: true,
      onProgress: (p: BootstrapProgress) => {
        const total = Object.values(p.manifest).reduce((sum, n) => sum + n, 0);
        const downloaded = Object.values(p.counts).reduce((sum, n) => sum + n, 0);
        const ratio = total > 0 ? Math.min(1, downloaded / total) : p.catchUpComplete ? 1 : 0.5;
        const pct = Math.min(95, Math.max(15, Math.round(15 + ratio * 75)));
        const currentEntity = p.entityOrder[p.currentEntityIndex] ?? 'catch-up changes';
        onProgress({
          state: p.catchUpComplete ? 'VERIFYING' : 'IN_PROGRESS',
          currentStep: p.catchUpComplete
            ? 'Verifying local database integrity…'
            : `Downloading ${currentEntity}…`,
          percent: pct,
          totalRecords: total,
          downloadedRecords: downloaded,
        });
      },
    });

    await runner.run();

    // End the registration web session so no user refresh token stays on POS device.
    try {
      await this.api.logout();
    } catch {
      // Non-fatal if already expired.
    }

    onProgress({
      state: 'READY',
      currentStep: 'Device ready for offline POS use',
      percent: 100,
      totalRecords: 0,
      downloadedRecords: 0,
    });

    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, registered.organizationId);
    }

    const meta = (await getWorkspaceMeta(db))!;
    void tempEngine;
    await this.attachDatabase(db, meta);
    return meta;
  }

  private async attachDatabase(db: PosDatabase, meta: WorkspaceMeta): Promise<void> {
    await this.teardown();
    this.db = db;

    const keyRecord = await db.deviceKeys.get('primary');
    if (keyRecord && keyRecord.privateKey instanceof CryptoKey && !meta.isDemoMode) {
      const transport = new FetchSyncTransport({ baseUrl: '' });
      const identity: DeviceIdentity = {
        organizationId: meta.organizationId,
        deviceId: meta.deviceId,
        branchId: meta.branchId,
        deviceCode: meta.deviceCode,
        privateKey: keyRecord.privateKey,
      };
      this.engine = new SyncEngine({
        db,
        transport,
        identity,
        appVersion: APP_VERSION,
        skipServiceWorkerCheck: true,
      });

      await this.engine.recoverInFlight();
      this.unsubEngine = this.engine.subscribe((snap) => {
        this.emitSync(snap);
      });
      const initial = await this.engine.getStatus();
      this.emitSync(initial);

      // Periodic sync while open (never blocks POS actions)
      this.syncTimer = setInterval(() => {
        void this.triggerSync();
      }, SYNC_INTERVAL_MS);

      if (typeof window !== 'undefined') {
        window.addEventListener('online', this.handleOnline);
        window.addEventListener('offline', this.handleOffline);
      }
    } else {
      await this.refreshLocalSyncStatus();
    }
  }

  private handleOnline = (): void => {
    void this.triggerSync();
  };

  private handleOffline = (): void => {
    void this.refreshLocalSyncStatus();
  };

  async refreshLocalSyncStatus(): Promise<AppSyncSnapshot> {
    if (this.engine) {
      const snap = await this.engine.getStatus();
      this.emitSync(snap);
      return snap;
    }
    if (!this.db) {
      this.emitSync(INITIAL_SYNC_SNAPSHOT);
      return INITIAL_SYNC_SNAPSHOT;
    }
    const counts = await getOutboxCounts(this.db);
    const openConflicts = await this.db.syncConflicts.where('status').equals('OPEN').count();
    const pendingCount = counts.PENDING + counts.IN_FLIGHT + counts.BLOCKED;
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : false;
    const snap: AppSyncSnapshot = {
      status:
        counts.REJECTED > 0
          ? 'SYNC_FAILED'
          : openConflicts > 0
            ? 'CONFLICT_DETECTED'
            : !isOnline
              ? 'OFFLINE'
              : pendingCount > 0
                ? 'PENDING_CHANGES'
                : 'SYNCED',
      pendingCount,
      rejectedCount: counts.REJECTED,
      quarantinedCount: counts.QUARANTINED,
      openConflictCount: openConflicts,
      isSyncing: false,
      isOnline,
      lastSyncedAt: new Date().toISOString(),
      lastErrorCode: null,
      lastErrorMessage: null,
      pullPaused: false,
      upgradeRequired: false,
      accessRemoved: false,
      authRequired: false,
      syncEpoch: (await getMeta(this.db, 'syncEpoch')) ?? null,
    };
    this.emitSync(snap);
    return snap;
  }

  /** Non-blocking sync notification called after local transactions commit. */
  notifyLocalWrite(): void {
    void this.refreshLocalSyncStatus();
    if (this.engine && (typeof navigator === 'undefined' || navigator.onLine)) {
      void this.engine.runCycle().catch(() => {
        // Sync errors are surfaced via SyncStatusSnapshot, never throw into POS actions.
      });
    }
  }

  async triggerSync(): Promise<AppSyncSnapshot> {
    if (this.engine) {
      try {
        const result = await this.engine.syncNow();
        return result.status;
      } catch {
        return this.engine.getStatus();
      }
    }
    return this.refreshLocalSyncStatus();
  }

  async exportEncryptedBackup(passphrase: string): Promise<EncryptedBackupFile> {
    if (!this.db) throw new Error('No active database');
    if (this.engine) {
      return this.engine.exportBackup(passphrase);
    }
    // Demo / local fallback without SyncEngine: use encryptBackup directly
    const { encryptBackup } = await import('@pos/sync-engine');
    const meta = await getWorkspaceMeta(this.db);
    if (!meta) throw new Error('Workspace not initialized');
    const ops = await this.db.syncOperations.toArray();
    const unsynced = ops
      .filter((o) => o.status !== 'ACKED')
      .sort((a, b) => a.deviceSeq - b.deviceSeq);
    return encryptBackup({ operations: unsynced, records: {}, pendingUploads: [] }, passphrase, {
      organizationId: meta.organizationId,
      deviceId: meta.deviceId,
      deviceCode: meta.deviceCode,
      iterations: 100_000,
    });
  }

  async importEncryptedBackup(
    encrypted: EncryptedBackupFile,
    passphrase: string,
  ): Promise<{ readonly operationCount: number; readonly serverResult?: Record<string, unknown> }> {
    const payload = await decryptBackup(encrypted, passphrase);
    let serverResult: Record<string, unknown> | undefined;
    if (this.api.getAccessToken()) {
      serverResult = await this.api.importRecoveryBackup(
        encrypted,
        payload.operations as unknown as Record<string, unknown>[],
      );
    }
    return {
      operationCount: payload.operations.length,
      ...(serverResult !== undefined ? { serverResult } : {}),
    };
  }

  async resetDevice(confirmPendingCount: number, hasExportedBackup: boolean): Promise<void> {
    if (!this.db) return;
    const counts = await getOutboxCounts(this.db);
    const unsynced = counts.PENDING + counts.IN_FLIGHT + counts.BLOCKED + counts.REJECTED;
    if (unsynced > 0 && (!hasExportedBackup || confirmPendingCount !== unsynced)) {
      throw new Error(
        `Cannot reset device with ${unsynced} unsynced operations until backup is exported and count is confirmed.`,
      );
    }
    const dbName = this.db.name;
    await this.teardown();
    if (typeof indexedDB !== 'undefined') {
      indexedDB.deleteDatabase(dbName);
    }
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY);
    }
  }

  async teardown(): Promise<void> {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.unsubEngine) {
      this.unsubEngine();
      this.unsubEngine = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('offline', this.handleOffline);
    }
    this.engine = null;
    if (this.db) {
      await this.db.close();
      this.db = null;
    }
  }
}

export const posRuntime = new PosRuntime();
