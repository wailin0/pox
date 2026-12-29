/**
 * Local transaction and outbox helpers (AGENTS.md invariants 1–3).
 *
 * A business action writes its records and its sync operation in ONE IndexedDB
 * transaction that always includes `syncOperations` and `meta`
 * (DATABASE_SCHEMA.md §14.1). Inside the transaction callback, await only Dexie
 * calls: compute ids and totals before opening the transaction.
 */
import { Dexie } from 'dexie';
import type { OperationPayload, OperationType } from '@pos/validation';
import type { PosDatabase, LocalTableName } from './db.js';
import { getMeta, setMeta } from './db.js';
import { uuidv7 } from './ids.js';
import type { SyncOperationRecord } from './records.js';

/** Business tables that may be passed to runLocalTransaction. */
export type LocalBusinessTableName = Exclude<LocalTableName, 'syncOperations' | 'meta'>;

/**
 * Throws unless the current Dexie transaction includes both syncOperations and
 * meta. Call inside a transaction callback.
 */
export function assertOutboxScope(): void {
  const tx = Dexie.currentTransaction;
  if (!tx) {
    throw new Error('This function must run inside a Dexie transaction (use runLocalTransaction)');
  }
  const stores = tx.storeNames;
  if (!stores.includes('syncOperations') || !stores.includes('meta')) {
    throw new Error('The transaction must include syncOperations and meta');
  }
}

/**
 * Runs `fn` in one read-write Dexie transaction over the business tables plus
 * `syncOperations` and `meta`. If `fn` throws, everything is rolled back.
 *
 * The callback must only await Dexie calls (directly or through local-db
 * helpers) and must never wait for the network.
 */
export async function runLocalTransaction<T>(
  db: PosDatabase,
  tables: readonly LocalBusinessTableName[],
  fn: () => Promise<T>,
): Promise<T> {
  const names = Array.from(new Set<string>(['syncOperations', 'meta', ...tables]));
  const tableInstances = names.map((name) => db.table(name));
  return db.transaction('rw', tableInstances, fn);
}

export interface NewOperationInput<Type extends OperationType> {
  readonly type: Type;
  readonly payload: OperationPayload<Type>;
  /** From the authenticated session, never from the payload. */
  readonly branchId: string;
  readonly actorMemberId: string;
  /** UTC ISO instant the action occurred on the device. */
  readonly occurredAt: string;
  /** Entity the operation mainly concerns (drives the per-record sync badge). */
  readonly entityId?: string;
  /** Override the generated UUIDv7 (tests, recovery import). */
  readonly opId?: string;
  /** Local recorded time. Defaults to occurredAt. */
  readonly recordedAt?: string;
}

/**
 * Appends one frozen operation to the outbox and advances the device sequence.
 * Must be called inside a runLocalTransaction transaction.
 *
 * `deviceSeq` increases by one per operation on this device and gives causal
 * order; the unique index on deviceSeq rejects duplicates.
 */
export async function appendOperation<Type extends OperationType>(
  db: PosDatabase,
  input: NewOperationInput<Type>,
): Promise<SyncOperationRecord> {
  assertOutboxScope();

  const current = await getMeta(db, 'nextDeviceSeq');
  const deviceSeq = current ?? 1;
  if (!Number.isSafeInteger(deviceSeq) || deviceSeq < 1) {
    throw new Error('meta.nextDeviceSeq is not a positive safe integer');
  }

  const recordedAt = input.recordedAt ?? input.occurredAt;
  const record: SyncOperationRecord = {
    opId: input.opId ?? uuidv7(),
    deviceSeq,
    type: input.type,
    payloadVersion: 1,
    branchId: input.branchId,
    actorMemberId: input.actorMemberId,
    occurredAt: input.occurredAt,
    payload: input.payload,
    status: 'PENDING',
    attemptCount: 0,
    createdAt: recordedAt,
    updatedAt: recordedAt,
  };
  if (input.entityId !== undefined) {
    record.entityId = input.entityId;
  }

  // Advance the counter and insert the outbox row in the same transaction.
  await setMeta(db, 'nextDeviceSeq', deviceSeq + 1);
  await db.syncOperations.add(record);
  return record;
}
