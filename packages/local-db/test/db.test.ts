import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LOCAL_MIGRATIONS,
  PosDatabase,
  SCHEMA_V1,
  appendOperation,
  getMeta,
  isUuidV7,
  posDatabaseName,
  runLocalTransaction,
  setMeta,
  uuidv7,
} from '../src/index.js';
import { openVersioned, testOrgId } from '../src/testing.js';

const opened: PosDatabase[] = [];

afterEach(async () => {
  for (const db of opened.splice(0)) {
    db.close();
  }
});

const orgId = (): string => testOrgId();

async function open(org = orgId()): Promise<PosDatabase> {
  const db = await openVersioned(org, LOCAL_MIGRATIONS);
  opened.push(db);
  return db;
}

const actor = {
  branchId: '0193a000-0000-7000-8000-0000000000b1',
  actorMemberId: '0193a000-0000-7000-8000-0000000000a1',
  occurredAt: '2026-12-29T04:12:09.114Z',
};

describe('database naming', () => {
  it('uses pos-{orgId} and rejects an empty org id', () => {
    expect(posDatabaseName('0193a000-0000-7000-8000-000000000001')).toBe(
      'pos-0193a000-0000-7000-8000-000000000001',
    );
    expect(() => posDatabaseName('')).toThrow(RangeError);
    expect(() => posDatabaseName('   ')).toThrow(RangeError);
  });

  it('opens the production name for an organization', async () => {
    const org = '0193a000-0000-7000-8000-0000000000ff';
    const db = new PosDatabase(org);
    opened.push(db);
    await db.open();
    expect(db.name).toBe(`pos-${org}`);
    db.close();
    await db.delete();
  });
});

describe('schema version 1', () => {
  it('creates every table from DATABASE_SCHEMA §14', async () => {
    const db = await open();
    const expectedNames = Object.keys(SCHEMA_V1).sort();
    expect(db.tables.map((table) => table.name).sort()).toEqual(expectedNames);
    expect(db.tables).toHaveLength(51);
  });

  it('uses id (or key/opId/stream) primary keys without auto-increment', async () => {
    const db = await open();
    const expectedPrimKey: Record<string, string> = {
      meta: 'key',
      syncOperations: 'opId',
      syncCheckpoints: 'stream',
    };
    for (const table of db.tables) {
      const expected = expectedPrimKey[table.name] ?? 'id';
      expect(table.schema.primKey.keyPath, table.name).toBe(expected);
      expect(table.schema.primKey.auto, table.name).toBe(false);
    }
  });

  it('keeps the documented indexes and unique constraints', async () => {
    const db = await open();

    const ops = db.syncOperations.schema;
    expect(ops.indexes.map((index) => index.name).sort()).toEqual(
      ['[status+deviceSeq]', 'deviceSeq', 'entityId'].sort(),
    );
    const deviceSeqIndex = ops.indexes.find((index) => index.name === 'deviceSeq');
    expect(deviceSeqIndex?.unique).toBe(true);

    const prices = db.productPrices.schema;
    expect(prices.indexes.map((index) => index.name)).toEqual([
      '[variantId+productUnitId+priceType]',
    ]);

    const movements = db.inventoryMovements.schema;
    expect(movements.indexes.map((index) => index.name).sort()).toEqual(
      ['[branchId+variantId+occurredAt]', 'opId', 'refId', 'unconfirmed'].sort(),
    );

    const customers = db.customers.schema;
    expect(customers.indexes.map((index) => index.name).sort()).toEqual(
      ['nameNormalized', 'phone'].sort(),
    );

    // Booleans cannot be indexed, so indexed flags are numbers.
    const schemaText = JSON.stringify(SCHEMA_V1);
    expect(schemaText).not.toMatch(/isActive,bool/);
  });

  it('round-trips a compound-index query on sales', async () => {
    const db = await open();
    await db.sales.bulkAdd([
      {
        id: 's1',
        receiptNumber: 'R-1',
        businessDate: '2026-12-29',
        occurredAt: actor.occurredAt,
        opId: 'op1',
      },
      {
        id: 's2',
        receiptNumber: 'R-2',
        businessDate: '2026-12-30',
        occurredAt: actor.occurredAt,
        opId: 'op2',
      },
    ]);
    const byDate = await db.sales.where('businessDate').equals('2026-12-29').toArray();
    expect(byDate.map((sale) => sale.id)).toEqual(['s1']);
  });
});

describe('typed meta', () => {
  it('reads undefined for unset keys and stores typed values', async () => {
    const db = await open();
    expect(await getMeta(db, 'nextDeviceSeq')).toBeUndefined();
    await setMeta(db, 'nextDeviceSeq', 7);
    await setMeta(db, 'branchId', actor.branchId);
    expect(await getMeta(db, 'nextDeviceSeq')).toBe(7);
    expect(await getMeta(db, 'branchId')).toBe(actor.branchId);
    expect((await db.meta.get('nextDeviceSeq'))?.value).toBe(7);
  });
});

describe('local transactions and outbox', () => {
  const settingsInput = {
    type: 'settings.update' as const,
    payload: {
      scope: 'ORGANIZATION' as const,
      key: 'sales.taxEnabled',
      base: false,
      value: true,
    },
    ...actor,
  };

  it('writes business rows and the outbox row together and assigns deviceSeq in order', async () => {
    const db = await open();

    const first = await runLocalTransaction(db, ['sales'], async () => {
      await db.sales.add({ id: 'sale-1', total: 1000 });
      return appendOperation(db, { ...settingsInput, entityId: 'sale-1' });
    });

    expect(first).toMatchObject({
      deviceSeq: 1,
      type: 'settings.update',
      payloadVersion: 1,
      branchId: actor.branchId,
      actorMemberId: actor.actorMemberId,
      occurredAt: actor.occurredAt,
      status: 'PENDING',
      attemptCount: 0,
      entityId: 'sale-1',
    });
    expect(isUuidV7(first.opId)).toBe(true);
    expect(await db.sales.get('sale-1')).toMatchObject({ total: 1000 });
    expect(await getMeta(db, 'nextDeviceSeq')).toBe(2);

    const second = await runLocalTransaction(db, [], async () =>
      appendOperation(db, settingsInput),
    );
    expect(second.deviceSeq).toBe(2);
    expect(second.opId).not.toBe(first.opId);
    expect(await db.syncOperations.count()).toBe(2);

    // Query the [status+deviceSeq] compound index in push order.
    const pending = await db.syncOperations
      .where('[status+deviceSeq]')
      .between(['PENDING', 0], ['PENDING', Number.MAX_SAFE_INTEGER])
      .toArray();
    expect(pending.map((op) => op.deviceSeq)).toEqual([1, 2]);
  });

  it('rolls back business rows, the outbox row and the sequence counter on failure', async () => {
    const db = await open();

    await expect(
      runLocalTransaction(db, ['sales', 'salePayments'], async () => {
        await db.sales.add({ id: 'sale-rollback', total: 500 });
        await appendOperation(db, settingsInput);
        await db.salePayments.add({ id: 'pay-1', saleId: 'sale-rollback', amount: 500 });
        throw new Error('simulated crash before commit');
      }),
    ).rejects.toThrow('simulated crash before commit');

    expect(await db.sales.count()).toBe(0);
    expect(await db.salePayments.count()).toBe(0);
    expect(await db.syncOperations.count()).toBe(0);
    expect(await getMeta(db, 'nextDeviceSeq')).toBeUndefined();

    // The next committed operation starts at deviceSeq 1.
    const op = await runLocalTransaction(db, [], async () => appendOperation(db, settingsInput));
    expect(op.deviceSeq).toBe(1);
  });

  it('refuses appendOperation outside a transaction or in a transaction without the outbox scope', async () => {
    const db = await open();
    await expect(appendOperation(db, settingsInput)).rejects.toThrow(/runLocalTransaction/);

    await expect(
      db.transaction('rw', db.sales, async () => appendOperation(db, settingsInput)),
    ).rejects.toThrow(/syncOperations and meta/);

    await expect(
      db.transaction('rw', [db.syncOperations], async () => appendOperation(db, settingsInput)),
    ).rejects.toThrow(/syncOperations and meta/);

    expect(await db.syncOperations.count()).toBe(0);
  });

  it('rejects a duplicate deviceSeq at the database level', async () => {
    const db = await open();
    const op = await runLocalTransaction(db, [], async () => appendOperation(db, settingsInput));
    await expect(db.syncOperations.add({ ...op, opId: uuidv7() })).rejects.toThrow();
    expect(await db.syncOperations.count()).toBe(1);
  });

  it('only exposes Dexie calls through the transaction callback and deduplicates tables', async () => {
    const db = await open();
    const result = await runLocalTransaction(db, ['sales', 'sales', 'customers'], async () => {
      await db.sales.add({ id: 's' });
      await db.customers.add({ id: 'c' });
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(await db.sales.get('s')).toBeDefined();
    expect(await db.customers.get('c')).toBeDefined();
  });
});

describe('uuidv7', () => {
  it('encodes the timestamp, version and variant bits', () => {
    const id = uuidv7({ nowMs: 0x0193_a000_0000 });
    expect(id).toMatch(/^0193a000-0000-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isUuidV7(id)).toBe(true);
    expect(uuidv7({ nowMs: 0 })).toMatch(
      /^00000000-0000-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('generates distinct ids at the same instant', () => {
    const ids = new Set(Array.from({ length: 200 }, () => uuidv7({ nowMs: 1_800_000_000_000 })));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(isUuidV7(id)).toBe(true);
    }
  });

  it('encodes the full 48-bit range and rejects out-of-range timestamps', () => {
    const max = uuidv7({ nowMs: 0xffff_ffff_ffff });
    expect(max.startsWith('ffffffff-ffff-7')).toBe(true);
    expect(() => uuidv7({ nowMs: -1 })).toThrow(RangeError);
    expect(() => uuidv7({ nowMs: 2 ** 48 })).toThrow(RangeError);
  });
});
