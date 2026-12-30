/**
 * Push batch selection and wire envelope helpers (SYNC_ENGINE.md §4 and §11).
 */
import type { SyncOperationRecord } from '@pos/local-db';
import { SYNC_LIMITS } from '@pos/validation';
import type { OutboxOperationRecord, WireOperationEnvelope } from './types.js';

export const PUSH_BATCH_MAX_OPS = SYNC_LIMITS.pushBatchOperations;
export const PUSH_BATCH_MAX_BYTES = SYNC_LIMITS.pushBatchBytes;
export const PUSH_SINGLE_OP_MAX_BYTES = SYNC_LIMITS.singleOperationBytes;

/** Fixed byte overhead reserved for `{batchId,syncEpoch,operations:[...]}`. */
const BATCH_WRAPPER_OVERHEAD_BYTES = 128;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

/** Extracts the immutable wire envelope from an outbox row. */
export function toWireEnvelope(op: SyncOperationRecord): WireOperationEnvelope {
  return {
    opId: op.opId,
    deviceSeq: op.deviceSeq,
    type: op.type,
    payloadVersion: op.payloadVersion,
    branchId: op.branchId,
    actorMemberId: op.actorMemberId,
    occurredAt: op.occurredAt,
    payload: op.payload,
  };
}

export interface SelectPushBatchOptions {
  readonly nowMs?: number;
  readonly maxOps?: number;
  readonly maxBytes?: number;
  readonly maxSingleOpBytes?: number;
  /** Whether to include due `BLOCKED` operations alongside `PENDING` ones. Defaults to true. */
  readonly includeBlocked?: boolean;
}

function isWaitingOnBackoff(op: SyncOperationRecord, nowMs: number): boolean {
  if (!op.nextAttemptAt) return false;
  const nextMs = Date.parse(op.nextAttemptAt);
  return Number.isFinite(nextMs) && nextMs > nowMs;
}

/**
 * Selects the next push batch in ascending `deviceSeq` order:
 * - Respects at most 100 ops and 512 KB (or 1 single op up to 1 MB).
 * - Preserves causal order among `PENDING` operations: if the oldest `PENDING`
 *   operation is waiting on backoff, no later `PENDING` operation is sent.
 * - `BLOCKED` and `REJECTED` operations never block the queue.
 */
export function selectPushBatch<T extends OutboxOperationRecord>(
  ops: readonly T[],
  options: SelectPushBatchOptions = {},
): T[] {
  const nowMs = options.nowMs ?? Date.now();
  const maxOps = options.maxOps ?? PUSH_BATCH_MAX_OPS;
  const maxBytes = options.maxBytes ?? PUSH_BATCH_MAX_BYTES;
  const maxSingleOpBytes = options.maxSingleOpBytes ?? PUSH_SINGLE_OP_MAX_BYTES;
  const includeBlocked = options.includeBlocked ?? true;

  const sorted = [...ops].sort((a, b) => a.deviceSeq - b.deviceSeq);

  const selected: T[] = [];
  let totalBytes = BATCH_WRAPPER_OVERHEAD_BYTES;
  let pendingHalted = false;

  for (const op of sorted) {
    if (op.status === 'ACKED' || op.status === 'QUARANTINED' || op.status === 'IN_FLIGHT') {
      continue;
    }
    if (op.status === 'REJECTED') {
      // REJECTED rows never stop the queue.
      continue;
    }

    if (op.status === 'PENDING') {
      if (pendingHalted) {
        continue;
      }
      if (isWaitingOnBackoff(op, nowMs)) {
        // Causal order: if a PENDING op is waiting on backoff, later PENDING ops wait too.
        pendingHalted = true;
        continue;
      }
    } else if (op.status === 'BLOCKED') {
      if (!includeBlocked || isWaitingOnBackoff(op, nowMs)) {
        // BLOCKED rows do not stop the queue.
        continue;
      }
    }

    const opBytes = utf8ByteLength(JSON.stringify(toWireEnvelope(op)));

    if (selected.length === 0) {
      if (opBytes > maxSingleOpBytes) {
        // Cannot send even alone; skip so other non-dependent operations aren't deadlocked.
        if (op.status === 'PENDING') {
          pendingHalted = true;
        }
        continue;
      }
      selected.push(op);
      totalBytes += opBytes;
      // A single op larger than the normal batch budget goes alone (SYNC_ENGINE.md §11).
      if (totalBytes >= maxBytes || selected.length >= maxOps) {
        break;
      }
      continue;
    }

    // Adding another operation requires a comma separator (+1 byte).
    if (selected.length >= maxOps || totalBytes + opBytes + 1 > maxBytes) {
      break;
    }
    selected.push(op);
    totalBytes += opBytes + 1;
  }

  return selected;
}

/**
 * Splits arbitrary operations into ordered batches respecting the 100 ops /
 * 512 KB (or 1 single op up to 1 MB) limit (used for quarantine uploads).
 */
export function chunkOperationsForUpload<T extends OutboxOperationRecord>(
  ops: readonly T[],
  options: Pick<SelectPushBatchOptions, 'maxOps' | 'maxBytes' | 'maxSingleOpBytes'> = {},
): T[][] {
  const maxOps = options.maxOps ?? PUSH_BATCH_MAX_OPS;
  const maxBytes = options.maxBytes ?? PUSH_BATCH_MAX_BYTES;
  const maxSingleOpBytes = options.maxSingleOpBytes ?? PUSH_SINGLE_OP_MAX_BYTES;

  const sorted = [...ops].sort((a, b) => a.deviceSeq - b.deviceSeq);
  const batches: T[][] = [];
  let current: T[] = [];
  let currentBytes = BATCH_WRAPPER_OVERHEAD_BYTES;

  for (const op of sorted) {
    const opBytes = utf8ByteLength(JSON.stringify(toWireEnvelope(op)));
    if (opBytes > maxSingleOpBytes) {
      continue;
    }
    if (current.length === 0) {
      current.push(op);
      currentBytes = BATCH_WRAPPER_OVERHEAD_BYTES + opBytes;
      if (currentBytes >= maxBytes || current.length >= maxOps) {
        batches.push(current);
        current = [];
        currentBytes = BATCH_WRAPPER_OVERHEAD_BYTES;
      }
      continue;
    }
    if (current.length >= maxOps || currentBytes + opBytes + 1 > maxBytes) {
      batches.push(current);
      current = [op];
      currentBytes = BATCH_WRAPPER_OVERHEAD_BYTES + opBytes;
      if (currentBytes >= maxBytes || current.length >= maxOps) {
        batches.push(current);
        current = [];
        currentBytes = BATCH_WRAPPER_OVERHEAD_BYTES;
      }
      continue;
    }
    current.push(op);
    currentBytes += opBytes + 1;
  }

  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}
