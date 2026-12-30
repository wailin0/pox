/**
 * Shared types for the offline-first sync engine (SYNC_ENGINE.md,
 * API_SPECIFICATION.md §9, DEVICE_MANAGEMENT.md, OFFLINE_ARCHITECTURE.md).
 */
import type { LocalRecord, SyncOperationRecord } from '@pos/local-db';
import type { OperationType } from '@pos/validation';

// ---------------------------------------------------------------------------
// User-visible sync status (SYNC_ENGINE.md §10 — priority order)
// ---------------------------------------------------------------------------

export const SYNC_STATUS = {
  ACCESS_REMOVED: 'ACCESS_REMOVED',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  SYNC_FAILED: 'SYNC_FAILED',
  CONFLICT_DETECTED: 'CONFLICT_DETECTED',
  OFFLINE: 'OFFLINE',
  SYNCING: 'SYNCING',
  PENDING_CHANGES: 'PENDING_CHANGES',
  SYNCED: 'SYNCED',
  ONLINE: 'ONLINE',
} as const;

export type SyncStatus = (typeof SYNC_STATUS)[keyof typeof SYNC_STATUS];

export interface SyncStatusSnapshot {
  readonly status: SyncStatus;
  readonly pendingCount: number;
  readonly rejectedCount: number;
  readonly quarantinedCount: number;
  readonly openConflictCount: number;
  readonly isSyncing: boolean;
  readonly isOnline: boolean;
  readonly lastSyncedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly pullPaused: boolean;
  readonly upgradeRequired: boolean;
  readonly accessRemoved: boolean;
  readonly authRequired: boolean;
  readonly syncEpoch: string | null;
}

export type SyncStatusListener = (snapshot: SyncStatusSnapshot) => void;

// ---------------------------------------------------------------------------
// Device identity & cryptographic key material
// ---------------------------------------------------------------------------

export interface DevicePublicKeyJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

export interface DeviceIdentity {
  readonly organizationId: string;
  readonly deviceId: string;
  readonly branchId: string;
  readonly deviceCode: string;
  readonly privateKey: CryptoKey;
  readonly publicKeyJwk?: DevicePublicKeyJwk;
  readonly installationId?: string;
}

export type DeviceChallengePurpose = 'TOKEN' | 'QUARANTINE';

export interface DeviceChallengeRequest {
  readonly deviceId: string;
  readonly purpose: DeviceChallengePurpose;
}

export interface DeviceChallengeResponse {
  readonly nonce: string;
  readonly expiresAt: string;
}

export interface DeviceTokenRequest {
  readonly deviceId: string;
  readonly nonce: string;
  readonly signature: string;
}

export interface DeviceTokenResponse {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly syncEpoch: string;
  readonly serverTime: string;
}

// ---------------------------------------------------------------------------
// Outbox & wire operation envelope
// ---------------------------------------------------------------------------

export interface WireOperationEnvelope {
  readonly opId: string;
  readonly deviceSeq: number;
  readonly type: OperationType;
  readonly payloadVersion: number;
  readonly branchId: string;
  readonly actorMemberId: string;
  readonly occurredAt: string;
  readonly payload: unknown;
}

/** Outbox row extended with the non-indexed `serverSeq` stamped on acknowledgement. */
export interface OutboxOperationRecord extends SyncOperationRecord {
  serverSeq?: number;
}

// ---------------------------------------------------------------------------
// Push protocol (API_SPECIFICATION.md §9.1, SYNC_ENGINE.md §5)
// ---------------------------------------------------------------------------

export type PushOperationStatus =
  | 'APPLIED'
  | 'APPLIED_WITH_CONFLICT'
  | 'DUPLICATE'
  | 'BLOCKED'
  | 'RETRY'
  | 'NOT_PROCESSED'
  | 'REJECTED';

export interface PushConflictRecord {
  readonly id: string;
  readonly type: string;
  readonly severity: 'INFO' | 'WARNING' | 'CRITICAL';
  readonly entityType: string;
  readonly entityId: string;
  readonly opId: string;
  readonly deviceId: string;
  readonly status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  readonly details?: Record<string, unknown>;
  readonly createdAt?: string;
}

export interface PushOperationResult {
  readonly opId: string;
  readonly status: PushOperationStatus;
  readonly serverSeq?: number;
  readonly code?: string;
  readonly message?: string;
  readonly conflicts?: readonly PushConflictRecord[];
  readonly record?: LocalRecord;
}

export interface PushRequestPayload {
  readonly batchId: string;
  readonly syncEpoch: string;
  readonly operations: readonly WireOperationEnvelope[];
}

export interface PushResponse {
  readonly serverTime: string;
  readonly syncEpoch: string;
  readonly results: readonly PushOperationResult[];
}

// ---------------------------------------------------------------------------
// Pull protocol (API_SPECIFICATION.md §9, SYNC_ENGINE.md §6)
// ---------------------------------------------------------------------------

export type PullChangeAction = 'UPSERT' | 'DELETE';

export interface PullChange {
  readonly seq: number;
  readonly entity: string;
  readonly id: string;
  readonly action: PullChangeAction;
  readonly data: LocalRecord;
}

export interface PullParams {
  readonly cursor: number | null;
  readonly limit?: number;
}

export interface PullResponse {
  readonly serverTime: string;
  readonly syncEpoch: string;
  readonly nextCursor: number;
  readonly hasMore: boolean;
  readonly changes: readonly PullChange[];
}

// ---------------------------------------------------------------------------
// Bootstrap protocol (OFFLINE_ARCHITECTURE.md §4, API_SPECIFICATION.md §9)
// ---------------------------------------------------------------------------

export type BootstrapManifest = Readonly<Record<string, number>>;

export interface BootstrapStartResponse {
  readonly bootstrapId: string;
  readonly snapshotCursor: number;
  readonly manifest: BootstrapManifest;
  readonly syncEpoch?: string;
}

export interface BootstrapPageParams {
  readonly bootstrapId: string;
  readonly entity: string;
  readonly pageToken?: string | null;
}

export interface BootstrapPageResponse {
  readonly items: readonly LocalRecord[];
  readonly nextPageToken: string | null;
}

export interface BootstrapCompleteParams {
  readonly bootstrapId: string;
  readonly counts: Readonly<Record<string, number>>;
}

// ---------------------------------------------------------------------------
// Quarantine protocol (API_SPECIFICATION.md §9.2, SECURITY.md §6.1)
// ---------------------------------------------------------------------------

export type QuarantineOperationStatus =
  'QUARANTINED' | 'ALREADY_QUARANTINED' | 'ALREADY_APPLIED' | 'DISCARDED' | 'MISMATCH' | 'INVALID';

export interface QuarantineUploadRequest {
  readonly deviceId: string;
  readonly nonce: string;
  readonly signature: string;
  readonly operations: readonly WireOperationEnvelope[];
}

export interface QuarantineOperationReceipt {
  readonly opId: string;
  readonly status: QuarantineOperationStatus;
}

export interface QuarantineUploadResponse {
  readonly results: readonly QuarantineOperationReceipt[];
}

// ---------------------------------------------------------------------------
// Heartbeat & product image upload (API_SPECIFICATION.md §4, §5.1)
// ---------------------------------------------------------------------------

export interface HeartbeatRequest {
  readonly appVersion: string;
  readonly pendingCount: number;
  readonly rejectedCount: number;
  readonly storage: {
    readonly usage: number;
    readonly quota: number;
  };
  readonly deviceTime: string;
}

export interface HeartbeatResponse {
  readonly serverTime: string;
  readonly entitlementToken: string | null;
}

export interface ProductImageUploadInput {
  readonly productId: string;
  readonly sha256: string;
  readonly contentType: string;
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly sortOrder: number;
  readonly actorMemberId?: string;
}

export interface ProductImageAttachResponse {
  readonly id: string;
  readonly sha256: string;
  readonly contentType: string;
  readonly width: number;
  readonly height: number;
  readonly sortOrder: number;
}

// ---------------------------------------------------------------------------
// Reachability & transport error
// ---------------------------------------------------------------------------

export interface PingResult {
  readonly reachable: boolean;
  readonly serverTime?: string;
}

export interface SyncTransportErrorOptions {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly retryAfterSec?: number;
  readonly requestId?: string;
  readonly cause?: unknown;
}

export class SyncTransportError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSec?: number;
  readonly requestId?: string;

  constructor(options: SyncTransportErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'SyncTransportError';
    this.status = options.status;
    this.code = options.code;
    if (options.retryAfterSec !== undefined) {
      this.retryAfterSec = options.retryAfterSec;
    }
    if (options.requestId !== undefined) {
      this.requestId = options.requestId;
    }
  }
}

export interface SyncTransport {
  ping(signal?: AbortSignal): Promise<PingResult>;
  deviceChallenge(request: DeviceChallengeRequest): Promise<DeviceChallengeResponse>;
  deviceToken(request: DeviceTokenRequest): Promise<DeviceTokenResponse>;
  push(token: string, request: PushRequestPayload): Promise<PushResponse>;
  pull(token: string, params: PullParams): Promise<PullResponse>;
  bootstrapStart(token: string): Promise<BootstrapStartResponse>;
  bootstrapPage(token: string, params: BootstrapPageParams): Promise<BootstrapPageResponse>;
  bootstrapComplete(token: string, params: BootstrapCompleteParams): Promise<void>;
  quarantineUpload(request: QuarantineUploadRequest): Promise<QuarantineUploadResponse>;
  heartbeat(token: string, request: HeartbeatRequest): Promise<HeartbeatResponse>;
  uploadProductImage(
    token: string,
    input: ProductImageUploadInput,
  ): Promise<ProductImageAttachResponse>;
}

// ---------------------------------------------------------------------------
// Encrypted backup file types (OFFLINE_ARCHITECTURE.md §7, SECURITY.md §5)
// ---------------------------------------------------------------------------

export interface SerializedPendingUpload {
  readonly id: string;
  readonly productId: string;
  readonly sha256: string;
  readonly contentType: string;
  readonly dataBase64: string;
  readonly width: number;
  readonly height: number;
  readonly sortOrder: number;
}

export interface BackupPayload {
  readonly operations: readonly OutboxOperationRecord[];
  readonly records: Readonly<Record<string, readonly LocalRecord[]>>;
  readonly pendingUploads: readonly SerializedPendingUpload[];
}

export interface BackupFileHeader {
  readonly formatVersion: 1;
  readonly organizationId: string;
  readonly deviceId: string;
  readonly deviceCode: string;
  readonly exportedAt: string;
  readonly kdf: 'PBKDF2-SHA-256';
  readonly iterations: number;
  readonly saltBase64: string;
  readonly ivBase64: string;
  readonly cipher: 'AES-256-GCM';
}

export interface EncryptedBackupFile {
  readonly header: BackupFileHeader;
  readonly ciphertextBase64: string;
}
