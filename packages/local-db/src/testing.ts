/**
 * Test helpers for migration tests (TESTING_STRATEGY scenario AG). Not part of
 * the production bundle entry point.
 */
import type { LocalMigration } from './migrations.js';
import { PosDatabase } from './db.js';

let counter = 0;

/** Unique org id so parallel test files never share an IndexedDB database. */
export function testOrgId(): string {
  counter += 1;
  return `0193a000-0000-7000-8000-${String(counter).padStart(12, '0')}`;
}

/**
 * Opens the database at the given migration list and resolves once ready.
 * Close it, then reopen with a longer list to exercise an upgrade.
 */
export async function openVersioned(
  orgId: string,
  migrations: readonly LocalMigration[],
): Promise<PosDatabase> {
  const db = new PosDatabase(orgId, { name: `pos-test-${orgId}`, migrations });
  db.on('versionchange', () => db.close());
  await db.open();
  return db;
}

/** Deletes a test database (only ever used for test databases). */
export async function deleteTestDatabase(orgId: string): Promise<void> {
  await PosDatabase.delete(`pos-test-${orgId}`);
}
