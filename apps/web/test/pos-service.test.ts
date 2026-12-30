import 'fake-indexeddb/auto';

import { PosDatabase, uuidv7 } from '@pos/local-db';
import { afterEach, describe, expect, it } from 'vitest';
import {
  completeSale,
  computeLocalReports,
  formatBusinessDate,
  listCashSessions,
  listCustomers,
  listSalesHistory,
  openCashSession,
  processReturn,
  searchCatalog,
  seedDemoOfflineWorkspace,
  verifyPinOffline,
} from '../src/services/pos-service';

const openDbs: PosDatabase[] = [];

async function createTestDb(): Promise<PosDatabase> {
  const id = uuidv7();
  const db = new PosDatabase(id, { name: `pos-web-test-${id}` });
  await db.open();
  openDbs.push(db);
  return db;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!;
    const name = db.name;
    db.close();
    await PosDatabase.delete(name);
  }
});

describe('pos-service offline-first workflows', () => {
  it('seeds demo workspace and searches catalog by English, Burmese, Zawgyi, and barcode', async () => {
    const db = await createTestDb();
    const creds = await seedDemoOfflineWorkspace(db);
    expect(creds.organizationId).toBeTruthy();
    expect(creds.ownerPin).toBe('123456');

    const all = await searchCatalog(db, '');
    expect(all.length).toBeGreaterThanOrEqual(5);

    // English search
    const riceEn = await searchCatalog(db, 'Paw San');
    expect(riceEn).toHaveLength(1);
    expect(riceEn[0]?.productName).toContain('Rice');

    // Burmese Unicode search
    const waterMy = await searchCatalog(db, 'သောက်ရေသန့်');
    expect(waterMy).toHaveLength(1);
    expect(waterMy[0]?.sku).toBe('DRK-WTR-1L');

    // Zawgyi input for "ကော်ဖီ" (visual-order vowel E \u1031 + consonant + Zawgyi asat \u1039)
    const coffeeZawgyi = '\u1031\u1000\u102C\u1039\u1016\u102E';
    const coffeeHits = await searchCatalog(db, coffeeZawgyi);
    expect(coffeeHits).toHaveLength(1);
    expect(coffeeHits[0]?.sku).toBe('DRK-COF-30');

    // Exact barcode search
    const barcodeHits = await searchCatalog(db, '8888001000011');
    expect(barcodeHits).toHaveLength(1);
    expect(barcodeHits[0]?.productName).toBe('Drinking Water 1L');
  });

  it('commits sale atomically with outbox, stock deduction, cash movement, customer credit, and double-tap idempotency', async () => {
    const db = await createTestDb();
    const nowMs = Date.UTC(2026, 11, 30, 4, 0, 0);
    const creds = await seedDemoOfflineWorkspace(db, nowMs);

    // Open cash session with 50,000 Ks opening float
    const session = await openCashSession(db, {
      openingFloat: 50_000,
      actorMemberId: creds.ownerMemberId,
      nowMs,
    });
    expect(session.status).toBe('OPEN');
    expect(session.expectedAmount).toBe(50_000);

    const water = (await searchCatalog(db, '8888001000011'))[0]!;
    const soap = (await searchCatalog(db, '8888003000015'))[0]!;
    const customers = await listCustomers(db);
    const customer = customers[0]!;
    const initialCustomerBalance = customer.displayedBalance;
    const initialWaterStock = water.displayedStockMilli;

    // 2 x 500 = 1,000 Ks + 1 x 1,200 = 1,200 Ks => Total 2,200 Ks
    // Split: 1,500 Ks cash (tendered 2,000 -> change 500) + 700 Ks customer credit
    const saleId = uuidv7({ nowMs: nowMs + 1000 });
    const saleInput = {
      saleId,
      priceType: 'RETAIL' as const,
      customerId: customer.id,
      cashSessionId: session.id,
      lines: [
        {
          lineId: 'l1',
          variantId: water.variantId,
          productUnitId: water.productUnitId,
          productName: water.productName,
          variantName: water.variantName,
          sku: water.sku,
          barcode: water.barcodes[0] ?? null,
          unitName: water.unitName,
          unitFactorMilli: water.unitFactorMilli,
          qtyMilli: 2000,
          unitPrice: water.retailPrice!,
          unitCostE4: (water.standardCost ?? 0) * 10_000,
          lineDiscount: null,
          taxRateBp: 0,
          taxInclusive: false,
        },
        {
          lineId: 'l2',
          variantId: soap.variantId,
          productUnitId: soap.productUnitId,
          productName: soap.productName,
          variantName: soap.variantName,
          sku: soap.sku,
          barcode: soap.barcodes[0] ?? null,
          unitName: soap.unitName,
          unitFactorMilli: soap.unitFactorMilli,
          qtyMilli: 1000,
          unitPrice: soap.retailPrice!,
          unitCostE4: (soap.standardCost ?? 0) * 10_000,
          lineDiscount: null,
          taxRateBp: 0,
          taxInclusive: false,
        },
      ],
      orderDiscount: null,
      payments: [
        {
          id: uuidv7({ nowMs: nowMs + 1000 }),
          method: 'CASH' as const,
          amount: 1500,
          tendered: 2000,
          verificationStatus: 'NOT_REQUIRED' as const,
        },
      ],
      creditAmount: 700,
      actorMemberId: creds.ownerMemberId,
      actorName: 'U Kyaw Min',
      discountLimitBp: 10_000,
      nowMs: nowMs + 1000,
    };

    const result = await completeSale(db, saleInput);
    expect(result.alreadySaved).toBe(false);
    expect(result.total).toBe(2200);
    expect(result.changeGiven).toBe(500);
    expect(result.receiptNumber).toMatch(/^YGN-POS01-\d{6}-0001$/);

    // Outbox has cashSession.open (#1) + sale.complete (#2)
    const ops = await db.syncOperations.orderBy('deviceSeq').toArray();
    expect(ops).toHaveLength(2);
    expect(ops[1]?.type).toBe('sale.complete');
    expect(ops[1]?.entityId).toBe(saleId);
    expect(ops[1]?.status).toBe('PENDING');

    // Water stock deducted by 2000 milli
    const updatedWater = (await searchCatalog(db, '8888001000011'))[0]!;
    expect(updatedWater.displayedStockMilli).toBe(initialWaterStock - 2000);

    // Customer balance increased by 700 Ks
    const updatedCustomer = (await listCustomers(db)).find((c) => c.id === customer.id)!;
    expect(updatedCustomer.displayedBalance).toBe(initialCustomerBalance + 700);

    // Cash session expected increased by 1,500 Ks (net cash, excluding change)
    const updatedSession = (await listCashSessions(db)).find((s) => s.id === session.id)!;
    expect(updatedSession.expectedAmount).toBe(51_500);

    // Double-tap with identical saleId returns alreadySaved=true and creates NO duplicate rows
    const dupResult = await completeSale(db, saleInput);
    expect(dupResult.alreadySaved).toBe(true);
    expect(dupResult.receiptNumber).toBe(result.receiptNumber);
    expect(await db.sales.count()).toBe(1);
    expect(await db.syncOperations.count()).toBe(2);
  });

  it('processes a partial return with restock, refund, and computes local offline reports', async () => {
    const db = await createTestDb();
    const nowMs = Date.UTC(2026, 11, 30, 5, 0, 0);
    const creds = await seedDemoOfflineWorkspace(db, nowMs);
    const session = await openCashSession(db, {
      openingFloat: 10_000,
      actorMemberId: creds.ownerMemberId,
      nowMs,
    });

    const water = (await searchCatalog(db, '8888001000011'))[0]!;
    const stockBefore = water.displayedStockMilli;
    const saleId = uuidv7({ nowMs: nowMs + 1000 });

    await completeSale(db, {
      saleId,
      priceType: 'RETAIL',
      customerId: null,
      cashSessionId: session.id,
      lines: [
        {
          lineId: 'l1',
          variantId: water.variantId,
          productUnitId: water.productUnitId,
          productName: water.productName,
          variantName: water.variantName,
          sku: water.sku,
          barcode: water.barcodes[0] ?? null,
          unitName: water.unitName,
          unitFactorMilli: water.unitFactorMilli,
          qtyMilli: 4000,
          unitPrice: 500,
          unitCostE4: 350 * 10_000,
          lineDiscount: null,
          taxRateBp: 0,
          taxInclusive: false,
        },
      ],
      orderDiscount: null,
      payments: [
        {
          id: uuidv7({ nowMs: nowMs + 1000 }),
          method: 'CASH',
          amount: 2000,
          tendered: 2000,
          verificationStatus: 'NOT_REQUIRED',
        },
      ],
      creditAmount: 0,
      actorMemberId: creds.ownerMemberId,
      actorName: 'U Kyaw Min',
      discountLimitBp: 10_000,
      nowMs: nowMs + 1000,
    });

    const history = await listSalesHistory(db);
    expect(history).toHaveLength(1);
    const saleItemId = history[0]!.items[0]!.id;

    // Return 1 of 4 bottles (refund 500 Ks, restock=true)
    const ret = await processReturn(db, {
      originalSaleId: saleId,
      reasonCode: 'CUSTOMER_RETURN',
      items: [{ saleItemId, qtyMilli: 1000, restock: true }],
      refundMethod: 'CASH',
      verificationStatus: 'NOT_REQUIRED',
      creditReduction: 0,
      cashSessionId: session.id,
      actorMemberId: creds.ownerMemberId,
      nowMs: nowMs + 2000,
    });

    expect(ret.refundTotal).toBe(500);
    const afterReturnWater = (await searchCatalog(db, '8888001000011'))[0]!;
    expect(afterReturnWater.displayedStockMilli).toBe(stockBefore - 3000);

    // Cash session expected: 10,000 + 2,000 - 500 = 11,500
    const updatedSession = (await listCashSessions(db)).find((s) => s.id === session.id)!;
    expect(updatedSession.expectedAmount).toBe(11_500);

    // Local report reflects netSales = 2000 - 500 = 1500 and includes asOf timestamp
    const today = formatBusinessDate(nowMs);
    const report = await computeLocalReports(db, today, today, nowMs + 3000);
    expect(report.asOf).toBe(new Date(nowMs + 3000).toISOString());
    expect(report.totalSalesCount).toBe(1);
    expect(report.grossSales).toBe(2000);
    expect(report.totalReturns).toBe(500);
    expect(report.netSales).toBe(1500);
    expect(report.byPaymentMethod).toHaveLength(1);
    expect(report.byPaymentMethod[0]?.method).toBe('CASH');
    expect(report.byPaymentMethod[0]?.total).toBe(2000);
    // Herbal Bath Soap starts at 4,000 <= 6,000 threshold
    expect(report.lowStockItems.some((i) => i.productName.includes('Soap'))).toBe(true);
  });

  it('enforces persisted 5-attempt PIN lockout and unlocks after lockout window', async () => {
    const db = await createTestDb();
    const baseMs = Date.UTC(2026, 11, 30, 6, 0, 0);
    const creds = await seedDemoOfflineWorkspace(db, baseMs);

    // 4 wrong attempts -> INVALID_PIN, not locked yet
    for (let i = 1; i <= 4; i += 1) {
      const attempt = await verifyPinOffline(db, creds.ownerMemberId, '000000', baseMs + i * 1000);
      expect(attempt.ok).toBe(false);
      expect(attempt.errorCode).toBe('INVALID_PIN');
      expect(attempt.failedAttempts).toBe(i);
    }

    // 5th wrong attempt -> LOCKED for 30s
    const fifth = await verifyPinOffline(db, creds.ownerMemberId, '000000', baseMs + 5000);
    expect(fifth.ok).toBe(false);
    expect(fifth.errorCode).toBe('LOCKED');
    expect(fifth.remainingLockMs).toBe(30_000);

    // Even the RIGHT PIN fails while locked (persisted in IndexedDB)
    const duringLock = await verifyPinOffline(db, creds.ownerMemberId, '123456', baseMs + 15_000);
    expect(duringLock.ok).toBe(false);
    expect(duringLock.errorCode).toBe('LOCKED');

    // After 30s expires, right PIN succeeds and resets failure count
    const afterLock = await verifyPinOffline(db, creds.ownerMemberId, '123456', baseMs + 36_000);
    expect(afterLock.ok).toBe(true);
    expect(afterLock.member?.memberId).toBe(creds.ownerMemberId);
    expect(afterLock.member?.roleName).toBe('OWNER');
  });
});
