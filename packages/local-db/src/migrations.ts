/**
 * Dexie version registry. Each entry is one released `version(n)` block.
 *
 * Rules (DATABASE_SCHEMA.md §14.2):
 * - A released entry is never edited; changes get a new, higher version.
 * - Changes are additive. A table is removed only two releases after the last write.
 * - `syncOperations` is never cleared and stored payloads are never rewritten.
 * - Upgrade callbacks run inside the IndexedDB version-change transaction, so
 *   they may only await Dexie/IndexedDB calls. A thrown error aborts the upgrade
 *   and leaves the old version intact.
 */
import type { Dexie, Transaction } from 'dexie';
import { SCHEMA_V1 } from './schema/v1.js';

export interface LocalMigration {
  readonly version: number;
  /** Schema delta for this version (tables to create/modify). May be empty. */
  readonly stores: Readonly<Record<string, string | null>>;
  /** Data migration run in the version-change transaction. */
  readonly upgrade?: (tx: Transaction) => void | Promise<void>;
}

/** Version 1: initial device schema. Frozen. */
export const MIGRATION_V1: LocalMigration = Object.freeze({
  version: 1,
  stores: SCHEMA_V1,
});

/** Released local migrations in ascending version order. Append only. */
export const LOCAL_MIGRATIONS: readonly LocalMigration[] = Object.freeze([MIGRATION_V1]);

export function applyMigrations(
  db: Dexie,
  migrations: readonly LocalMigration[] = LOCAL_MIGRATIONS,
): void {
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      throw new RangeError(`Invalid local migration version: ${String(migration.version)}`);
    }
    if (migration.version <= previous) {
      throw new RangeError(
        `Local migrations must be strictly increasing (got ${migration.version} after ${previous})`,
      );
    }
    if (previous === 0 && migration.version !== 1) {
      throw new RangeError('Local migrations must start at version 1');
    }
    const version = db.version(migration.version).stores(migration.stores);
    if (migration.upgrade) {
      version.upgrade(migration.upgrade);
    }
    previous = migration.version;
  }
}
