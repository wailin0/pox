/**
 * Local record types for infrastructure tables and meta values.
 * Business tables carry the camelCase wire DTO plus the local-only fields listed
 * in DATABASE_SCHEMA.md §14 (opId, serverSeq, unconfirmed, serverQtyMilli,
 * serverBalance, lastSeq, nameNormalized).
 */
import type { OperationType } from '@pos/validation';

export type MetaKey =
  | 'deviceId'
  | 'branchId'
  | 'deviceCode'
  | 'nextDeviceSeq'
  | 'receiptCounters'
  | 'bootstrapState'
  | 'syncEpoch'
  | 'clockOffsetMs'
  | 'entitlementToken';

export interface MetaValueMap {
  deviceId: string;
  branchId: string;
  deviceCode: string;
  /** Next deviceSeq to hand out. Starts at 1. */
  nextDeviceSeq: number;
  /** Receipt counters keyed by `branchId:businessDate:prefix` or similar. */
  receiptCounters: Record<string, number>;
  bootstrapState: 'NOT_STARTED' | 'IN_PROGRESS' | 'VERIFYING' | 'READY';
  syncEpoch: string;
  clockOffsetMs: number;
  entitlementToken: string | null;
}

export interface MetaRecord {
  key: MetaKey;
  value: unknown;
}

/** Non-extractable CryptoKey stored per device (never leaves the device). */
export interface DeviceKeyRecord {
  id: string;
  [key: string]: unknown;
}

export type OutboxStatus =
  'PENDING' | 'IN_FLIGHT' | 'ACKED' | 'BLOCKED' | 'REJECTED' | 'QUARANTINED';

/**
 * Outbox row. Envelope fields (opId, deviceSeq, type, payloadVersion, branchId,
 * actorMemberId, occurredAt) and payload are frozen at write time; a retry sends
 * identical content (SYNC_ENGINE.md §1, §4).
 */
export interface SyncOperationRecord {
  opId: string;
  deviceSeq: number;
  type: OperationType;
  payloadVersion: number;
  branchId: string;
  actorMemberId: string;
  occurredAt: string;
  payload: unknown;
  status: OutboxStatus;
  /** Entity the operation mainly concerns, for the per-record sync badge. */
  entityId?: string;
  attemptCount: number;
  nextAttemptAt?: string;
  lastError?: string;
  sentAt?: string;
  ackedAt?: string;
  resultCode?: string;
  createdAt: string;
  updatedAt: string;
}

/** Pull cursor per stream (`changes`). Written with the pulled rows. */
export interface SyncCheckpointRecord {
  stream: string;
  /** Last server seq applied; null before the first page. */
  cursor: number | null;
  updatedAt?: string;
}

export interface SyncConflictRecord {
  id: string;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  entityId: string;
  [key: string]: unknown;
}

/** DATABASE_SCHEMA.md §14: {sha256, contentType, blob, width, height, sortOrder, attemptCount, nextAttemptAt, lastError}. */
export interface PendingUploadRecord {
  id: string;
  productId: string;
  sha256: string;
  contentType: string;
  blob: Blob;
  width: number;
  height: number;
  sortOrder: number;
  attemptCount: number;
  nextAttemptAt: string | null;
  lastError: string | null;
}

export interface LocalAuditEventRecord {
  id: string;
  occurredAt: string;
  [key: string]: unknown;
}
