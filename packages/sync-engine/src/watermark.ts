/**
 * Pure watermark overlay, state rebasing, and backoff helpers
 * (SYNC_ENGINE.md §4 and §7).
 */
import type { LocalRecord, SyncOperationRecord } from '@pos/local-db';

export interface LocalStockMovementOverlay {
  readonly quantityDeltaMilli: number;
  readonly serverSeq?: number | null;
}

export interface LocalBalanceTransactionOverlay {
  readonly amount: number;
  readonly serverSeq?: number | null;
}

/**
 * Watermark overlay for stock (SYNC_ENGINE.md §7 Rule 5):
 *   displayed = serverQtyMilli + Σ local movements where serverSeq is null OR serverSeq > rowLastSeq
 */
export function computeDisplayedStock(
  serverQtyMilli: number,
  rowLastSeq: number,
  localMovements: readonly LocalStockMovementOverlay[],
): number {
  let displayed = serverQtyMilli;
  for (const movement of localMovements) {
    if (
      movement.serverSeq === null ||
      movement.serverSeq === undefined ||
      movement.serverSeq > rowLastSeq
    ) {
      displayed += movement.quantityDeltaMilli;
    }
  }
  return displayed;
}

/**
 * Watermark overlay for customer and supplier balances (SYNC_ENGINE.md §7 Rule 5):
 *   displayed = serverBalance + Σ local transactions where serverSeq is null OR serverSeq > rowLastSeq
 */
export function computeDisplayedBalance(
  serverBalance: number,
  rowLastSeq: number,
  localTransactions: readonly LocalBalanceTransactionOverlay[],
): number {
  let displayed = serverBalance;
  for (const entry of localTransactions) {
    if (entry.serverSeq === null || entry.serverSeq === undefined || entry.serverSeq > rowLastSeq) {
      displayed += entry.amount;
    }
  }
  return displayed;
}

/**
 * True when a local ledger entry's serverSeq is already folded into a pulled
 * projection row (so the local entry can be marked `unconfirmed = 0`).
 */
export function isLedgerConfirmedByRow(
  entryServerSeq: number | null | undefined,
  rowLastSeq: number,
): boolean {
  return entryServerSeq !== null && entryServerSeq !== undefined && entryServerSeq <= rowLastSeq;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type RebaseableOperation = Pick<SyncOperationRecord, 'type' | 'deviceSeq' | 'payload'>;

/**
 * Rebases a pulled server record with this device's unresolved state
 * operations in `deviceSeq` order (SYNC_ENGINE.md §7 Rule 4).
 *
 * The screen shows "server state plus my pending edits".
 */
export function rebaseStateRecord<T extends LocalRecord>(
  serverRecord: T,
  unresolvedOpsForEntity: readonly RebaseableOperation[],
): T {
  if (unresolvedOpsForEntity.length === 0) {
    return { ...serverRecord };
  }
  const ordered = [...unresolvedOpsForEntity].sort((a, b) => a.deviceSeq - b.deviceSeq);
  const merged: LocalRecord = { ...serverRecord };

  for (const op of ordered) {
    if (!isPlainObject(op.payload)) continue;

    if (op.type === 'settings.update') {
      if ('value' in op.payload) {
        merged.value = op.payload.value;
      }
      continue;
    }

    if (op.type === 'price.set') {
      if ('amount' in op.payload) {
        merged.amount = op.payload.amount;
      }
      continue;
    }

    if (op.type.endsWith('.update')) {
      const changes = op.payload.changes;
      if (isPlainObject(changes)) {
        for (const [key, value] of Object.entries(changes)) {
          merged[key] = value;
        }
      }
    }
  }

  return merged as T;
}

export const MAX_BACKOFF_MS = 300_000;

/**
 * Full-jitter exponential backoff (SYNC_ENGINE.md §4):
 *   random(0, min(300_000, 2^attempt * 1000))
 */
export function computeBackoffMs(attemptCount: number, rand: () => number = Math.random): number {
  const attempt = Math.max(0, Math.floor(attemptCount));
  const expMs = Math.min(MAX_BACKOFF_MS, Math.pow(2, attempt) * 1000);
  const factor = Math.min(1, Math.max(0, rand()));
  return Math.floor(factor * expMs);
}
