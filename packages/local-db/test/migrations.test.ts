import 'fake-indexeddb/auto';
import type { Dexie } from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LOCAL_MIGRATIONS,
  MIGRATION_V1,
  PosDatabase,
  applyMigrations,
  appendOperation,
  getMeta,
  runLocalTransaction,
  type LocalMigration,
} from '../src/index.js';
import { deleteTestDatabase, openVersioned, testOrgId } from '../src/testing.js';

const opened: PosDatabase[] = [];

afterEach(async () => {
  for (const db of opened.splice(0)) {
    db.close();
  }
});

const actor = {
  branchId: '0193a000-0000-7000-8000-0000000000b1',
  actorMemberId: '0193a000-0000-7000-8000-0000000000a1',
  occurredAt: '2026-12-29T04:12:09.114Z',
};

/** Seeds `count` unsynced operations and returns them in push order. */
async function seedUnsynced(db: PosDatabase, count: number) {
  return runLocalTransaction(db, ['sales', 'carts'], async () => {
    const operations = [];
    for (let index = 0; index < count; index += 1) {
      const op = await appendOperation(db, {
        type: 'settings.update',
        payload: {
          scope: 'ORGANIZATION',
          key: 'sales.allowNegativeStock',
          base: index % 2 === 0,
          value: index % 2 === 1,
        },
        ...actor,
        entityId: `entity-${index}`,
      });
      operations.push(op);
    }
    await db.sales.add({ id: 'sale-pending', total: 123_400 });
    await db.carts.add({ id: 'cart-1', status: 'OPEN', updatedAt: actor.occurredAt });
    return operations;
  });
}

/**
 * Example of a future additive release. It is defined in the test on purpose:
 * released migrations in `src/migrations.ts` are append-only.
 */
function makeV2(overrides: { upgrade?: LocalMigration['upgrade'] } = {}): LocalMigration {
  return {
    version: 2,
    stores: { reminders: 'id, dueAt' },
    upgrade:
      overrides.upgrade ??
      ((tx) => {
        tx.table('meta').put({ key: 'remindersInitialised', value: true });
      }),
  };
}

describe('migration registry', () => {
  it('rejects an invalid migration list', () => {
    const chain = {
      stores: () => chain,
      upgrade: () => chain,
    };
    const db = { version: () => chain } as unknown as Dexie;
    expect(() => applyMigrations(db, [])).not.toThrow();
    expect(() => applyMigrations(db, [{ version: 2, stores: {} }])).toThrow(/start at version 1/);
    expect(() => applyMigrations(db, [MIGRATION_V1, { version: 1, stores: {} }])).toThrow(
      /strictly increasing/,
    );
    expect(() =>
      applyMigrations(db, [MIGRATION_V1, { version: 3, stores: {} }, { version: 2, stores: {} }]),
    ).toThrow(/strictly increasing/);
  });
});

describe('upgrades with pending work (scenario AG)', () => {
  it('keeps all 50 unsynced operations and their order across a schema upgrade', async () => {
    const orgId = testOrgId();
    const v1 = await openVersioned(orgId, LOCAL_MIGRATIONS);
    opened.push(v1);
    const before = await seedUnsynced(v1, 50);
    expect(before).toHaveLength(50);
    expect(await getMeta(v1, 'nextDeviceSeq')).toBe(51);
    v1.close();

    const v2 = await openVersioned(orgId, [...LOCAL_MIGRATIONS, makeV2()]);
    opened.push(v2);

    const after = await v2.syncOperations.orderBy('deviceSeq').toArray();
    expect(after).toEqual(before);
    expect(after.map((op) => op.deviceSeq)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 51 - 50),
    );
    expect(after.every((op) => op.status === 'PENDING')).toBe(true);
    expect(await getMeta(v2, 'nextDeviceSeq')).toBe(51);
    expect(await v2.sales.get('sale-pending')).toMatchObject({ total: 123_400 });
    expect(await v2.carts.count()).toBe(1);

    // New table exists and the upgrade callback ran inside the version-change transaction.
    expect(await v2.table('reminders').count()).toBe(0);
    expect((await v2.meta.get('remindersInitialised'))?.value).toBe(true);

    // Writes continue after the upgrade without reusing deviceSeq values.
    const next = await runLocalTransaction(v2, [], async () =>
      appendOperation(v2, {
        type: 'settings.update',
        payload: { scope: 'ORGANIZATION', key: 'sales.taxEnabled', base: false, value: true },
        ...actor,
      }),
    );
    expect(next.deviceSeq).toBe(51);
    await deleteTestDatabase(orgId);
  });

  it('aborts a failing upgrade, leaves the old version intact and preserves pending work', async () => {
    const orgId = testOrgId();
    const v1 = await openVersioned(orgId, LOCAL_MIGRATIONS);
    opened.push(v1);
    const before = await seedUnsynced(v1, 50);
    v1.close();

    const failing = new PosDatabase(orgId, {
      name: `pos-test-${orgId}`,
      migrations: [
        ...LOCAL_MIGRATIONS,
        makeV2({
          upgrade: () => {
            throw new Error('simulated upgrade failure');
          },
        }),
      ],
    });
    await expect(failing.open()).rejects.toThrow('simulated upgrade failure');
    failing.close();

    // The database is still at version 1 and every pending operation is intact.
    const reopened = await openVersioned(orgId, LOCAL_MIGRATIONS);
    opened.push(reopened);
    expect(reopened.verno).toBe(1);
    expect(reopened.tables.map((table) => table.name)).not.toContain('reminders');
    const after = await reopened.syncOperations.orderBy('deviceSeq').toArray();
    expect(after).toEqual(before);
    expect(await getMeta(reopened, 'nextDeviceSeq')).toBe(51);
    expect(await reopened.meta.get('remindersInitialised')).toBeUndefined();

    // Work can continue on the old version.
    const next = await runLocalTransaction(reopened, [], async () =>
      appendOperation(reopened, {
        type: 'settings.update',
        payload: { scope: 'ORGANIZATION', key: 'sales.taxEnabled', base: false, value: true },
        ...actor,
      }),
    );
    expect(next.deviceSeq).toBe(51);
    await deleteTestDatabase(orgId);
  });

  it('can be retried with a fixed upgrade after a failure', async () => {
    const orgId = testOrgId();
    const v1 = await openVersioned(orgId, LOCAL_MIGRATIONS);
    opened.push(v1);
    await seedUnsynced(v1, 3);
    v1.close();

    const broken = new PosDatabase(orgId, {
      name: `pos-test-${orgId}`,
      migrations: [
        ...LOCAL_MIGRATIONS,
        makeV2({
          upgrade: () => {
            throw new Error('bad release');
          },
        }),
      ],
    });
    await expect(broken.open()).rejects.toThrow('bad release');
    broken.close();

    const fixed = await openVersioned(orgId, [...LOCAL_MIGRATIONS, makeV2()]);
    opened.push(fixed);
    expect(fixed.verno).toBe(2);
    expect(await fixed.syncOperations.count()).toBe(3);
    expect((await fixed.meta.get('remindersInitialised'))?.value).toBe(true);
    await deleteTestDatabase(orgId);
  });

  it('runs an upgrade-only release (empty schema delta)', async () => {
    const orgId = testOrgId();
    const v1 = await openVersioned(orgId, LOCAL_MIGRATIONS);
    opened.push(v1);
    await seedUnsynced(v1, 2);
    v1.close();

    const v2 = await openVersioned(orgId, [
      ...LOCAL_MIGRATIONS,
      {
        version: 2,
        stores: {},
        upgrade: (tx) => {
          tx.table('meta').put({ key: 'upgraded', value: true });
        },
      },
    ]);
    opened.push(v2);
    expect(v2.verno).toBe(2);
    expect((await v2.meta.get('upgraded'))?.value).toBe(true);
    expect(await v2.syncOperations.count()).toBe(2);
    await deleteTestDatabase(orgId);
  });
});
