import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  bearer,
  createDeviceKey,
  createTestContext,
  registerTenant,
  type RegisteredTenant,
  type TestContext,
} from './harness.js';
import { canonicalJson, sha256Base64Url } from '../src/common/crypto.js';
import { uuidv7 } from '../src/common/ids.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.close();
});

async function registerAndAuthDevice(tenant: RegisteredTenant, name = 'Counter 1') {
  const key = await createDeviceKey();
  const reg = await request(ctx.app.getHttpServer())
    .post('/v1/devices')
    .set(bearer(tenant.token))
    .send({
      installationId: uuidv7(),
      branchId: tenant.branch.id,
      name,
      platform: 'android-chrome',
      appVersion: '1.0.0',
      publicKey: key.publicKey,
    })
    .expect(201);

  const ch = await request(ctx.app.getHttpServer())
    .post('/v1/auth/device-challenge')
    .send({ deviceId: reg.body.deviceId, purpose: 'TOKEN' })
    .expect(200);
  const sig = await key.sign(`pos-token-v1\n${reg.body.deviceId}\n${ch.body.nonce}`);
  const tok = await request(ctx.app.getHttpServer())
    .post('/v1/auth/device-token')
    .send({ deviceId: reg.body.deviceId, nonce: ch.body.nonce, signature: sig })
    .expect(200);

  return {
    deviceId: reg.body.deviceId as string,
    deviceCode: reg.body.deviceCode as string,
    syncEpoch: tok.body.syncEpoch as string,
    deviceToken: tok.body.accessToken as string,
    key,
  };
}

describe('Phase 4–8 Sync Core: push, idempotency, pull, bootstrap, conflicts and quarantine', () => {
  it('supports full walking skeleton (customer create/update), idempotency (U), field merge (Y/C3/C4) and pull across two devices', async () => {
    const tenant = await registerTenant(ctx.app);
    const devA = await registerAndAuthDevice(tenant, 'Device A');
    const devB = await registerAndAuthDevice(tenant, 'Device B');
    const srv = ctx.app.getHttpServer();

    const customerId = uuidv7();
    const createOpId = uuidv7();
    const nowIso = new Date().toISOString();

    const createOp = {
      opId: createOpId,
      deviceSeq: 1,
      type: 'customer.create',
      payloadVersion: 1,
      branchId: tenant.branch.id,
      actorMemberId: tenant.memberId,
      occurredAt: nowIso,
      payload: {
        customer: {
          id: customerId,
          name: 'Daw Mya',
          phone: '+9595001122',
          note: 'Regular',
          creditLimit: 50_000,
        },
      },
    };

    // Push from Device A.
    const push1 = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({ batchId: uuidv7(), syncEpoch: devA.syncEpoch, operations: [createOp] })
      .expect(200);
    expect(push1.body.results[0].status).toBe('APPLIED');
    const serverSeq1 = push1.body.results[0].serverSeq as number;
    expect(serverSeq1).toBeGreaterThan(0);

    // Scenario U: retry exact same opId -> DUPLICATE with identical serverSeq.
    const retry = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({ batchId: uuidv7(), syncEpoch: devA.syncEpoch, operations: [createOp] })
      .expect(200);
    expect(retry.body.results[0].status).toBe('DUPLICATE');
    expect(retry.body.results[0].serverSeq).toBe(serverSeq1);

    // Reuse same opId with different payload -> REJECTED IDEMPOTENCY_KEY_REUSED.
    const reused = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devA.syncEpoch,
        operations: [
          {
            ...createOp,
            payload: { customer: { id: customerId, name: 'Tampered', phone: '+9595001122' } },
          },
        ],
      })
      .expect(200);
    expect(reused.body.results[0].status).toBe('REJECTED');
    expect(reused.body.results[0].code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Device B pulls and receives Daw Mya.
    const pullB = await request(srv)
      .get('/v1/sync/pull?cursor=0')
      .set({ ...bearer(devB.deviceToken), 'X-Sync-Protocol': '1' })
      .expect(200);
    const pulledCustomer = pullB.body.changes.find(
      (c: { entity: string; id: string }) => c.entity === 'customer' && c.id === customerId,
    );
    expect(pulledCustomer).toBeDefined();
    expect(pulledCustomer.data.name).toBe('Daw Mya');

    // Scenario Y / C3 / C4: Device A updates name, Device B updates name (clash) AND phone (clean merge).
    const editA = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devA.syncEpoch,
        operations: [
          {
            opId: uuidv7(),
            deviceSeq: 2,
            type: 'customer.update',
            payloadVersion: 1,
            branchId: tenant.branch.id,
            actorMemberId: tenant.memberId,
            occurredAt: nowIso,
            payload: {
              id: customerId,
              baseVersion: 1,
              base: { name: 'Daw Mya' },
              changes: { name: 'Daw Mya (VIP)' },
            },
          },
        ],
      })
      .expect(200);
    expect(editA.body.results[0].status).toBe('APPLIED');

    const editB = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devB.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devB.syncEpoch,
        operations: [
          {
            opId: uuidv7(),
            deviceSeq: 1,
            type: 'customer.update',
            payloadVersion: 1,
            branchId: tenant.branch.id,
            actorMemberId: tenant.memberId,
            occurredAt: nowIso,
            payload: {
              id: customerId,
              baseVersion: 1,
              base: { name: 'Daw Mya', phone: '+9595001122' },
              changes: { name: 'Daw Mya Retail', phone: '+9595009999' },
            },
          },
        ],
      })
      .expect(200);
    expect(editB.body.results[0].status).toBe('APPLIED_WITH_CONFLICT');
    // Server value ('Daw Mya (VIP)') wins clash on name, while clean phone change applies!
    expect(editB.body.results[0].record.name).toBe('Daw Mya (VIP)');
    expect(editB.body.results[0].record.phone).toBe('+9595009999');
    expect(editB.body.results[0].conflicts[0].type).toBe('FIELD_CLASH');

    // Conflict appears in GET /v1/sync/conflicts and can be resolved once.
    const conflictsList = await request(srv)
      .get('/v1/sync/conflicts?status=OPEN')
      .set(bearer(tenant.token))
      .expect(200);
    expect(conflictsList.body.items).toHaveLength(1);
    const conflictId = conflictsList.body.items[0].id as string;

    await request(srv)
      .post(`/v1/sync/conflicts/${conflictId}/resolve`)
      .set(bearer(tenant.token))
      .send({ resolution: 'KEEP_SERVER', note: 'VIP name is correct' })
      .expect(200);

    const doubleResolve = await request(srv)
      .post(`/v1/sync/conflicts/${conflictId}/resolve`)
      .set(bearer(tenant.token))
      .send({ resolution: 'DISMISSED', note: 'Again' })
      .expect(409);
    expect(doubleResolve.body.code).toBe('ALREADY_RESOLVED');
  });

  it('handles full selling, stock (C1 NEGATIVE_STOCK), return (C5 OVER_RETURN), credit (C6), cash session and bootstrap (B/AO)', async () => {
    const tenant = await registerTenant(ctx.app);
    const devA = await registerAndAuthDevice(tenant, 'POS A');
    const devB = await registerAndAuthDevice(tenant, 'POS B');
    const srv = ctx.app.getHttpServer();
    const nowIso = new Date().toISOString();
    const today = nowIso.slice(0, 10);

    // Create unit and expense category via REST (verifies AO: expenseCategories in bootstrap).
    const unit = await request(srv)
      .post('/v1/units')
      .set(bearer(tenant.token))
      .send({ code: 'btl', nameEn: 'Bottle', nameMy: 'ပုလင်း', allowsFraction: false })
      .expect(201);
    await request(srv)
      .post('/v1/expense-categories')
      .set(bearer(tenant.token))
      .send({ name: 'Utilities', nameAlt: 'မီတာခ', isActive: true })
      .expect(201);

    // Bootstrap Device A and verify manifest + expenseCategories + completion.
    const bs = await request(srv)
      .post('/v1/sync/bootstrap')
      .set(bearer(devA.deviceToken))
      .expect(200);
    expect(bs.body.manifest.expenseCategories).toBe(1);
    expect(bs.body.manifest.units).toBe(1);

    const expPage = await request(srv)
      .get(`/v1/sync/bootstrap/${bs.body.bootstrapId}/expenseCategories`)
      .set(bearer(devA.deviceToken))
      .expect(200);
    expect(expPage.body.items).toHaveLength(1);
    expect(expPage.body.items[0].name).toBe('Utilities');

    await request(srv)
      .post(`/v1/sync/bootstrap/${bs.body.bootstrapId}/complete`)
      .set(bearer(devA.deviceToken))
      .send({ counts: bs.body.manifest })
      .expect(204);

    // Push product.create, inventory.adjust (+5), cashSession.open, customer.create (creditLimit 5000).
    const productId = uuidv7();
    const variantId = uuidv7();
    const puId = uuidv7();
    const priceId = uuidv7();
    const cashSessionId = uuidv7();
    const customerId = uuidv7();

    const setupBatch = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devA.syncEpoch,
        operations: [
          {
            opId: uuidv7(),
            deviceSeq: 1,
            type: 'product.create',
            payloadVersion: 1,
            branchId: tenant.branch.id,
            actorMemberId: tenant.memberId,
            occurredAt: nowIso,
            payload: {
              product: { id: productId, name: 'Water 1L', trackStock: true, isActive: true },
              variants: [
                {
                  id: variantId,
                  productId,
                  name: 'Default',
                  sku: 'WTR-1L',
                  baseUnitId: unit.body.id,
                  standardCost: 300,
                  lowStockThresholdMilli: 2000,
                  isDefault: true,
                  isActive: true,
                  units: [
                    { id: puId, variantId, unitId: unit.body.id, factorMilli: 1000, isBase: true },
                  ],
                  barcodes: [{ id: uuidv7(), variantId, code: '883000111222' }],
                  prices: [
                    {
                      id: priceId,
                      variantId,
                      productUnitId: puId,
                      priceType: 'RETAIL',
                      branchId: null,
                      amount: 1000,
                    },
                  ],
                },
              ],
            },
          },
          {
            opId: uuidv7(),
            deviceSeq: 2,
            type: 'inventory.adjust',
            payloadVersion: 1,
            branchId: tenant.branch.id,
            actorMemberId: tenant.memberId,
            occurredAt: nowIso,
            payload: {
              adjustment: { id: uuidv7(), reasonCode: 'OPENING', note: 'Opening count' },
              items: [
                {
                  id: uuidv7(),
                  stockAdjustmentId: uuidv7(), // overridden below — keep consistent
                  variantId,
                  quantityDeltaMilli: 5000,
                  expectedQuantityMilli: 0,
                  countedQuantityMilli: 5000,
                  movementId: uuidv7(),
                },
              ],
            },
          },
          {
            opId: uuidv7(),
            deviceSeq: 3,
            type: 'cashSession.open',
            payloadVersion: 1,
            branchId: tenant.branch.id,
            actorMemberId: tenant.memberId,
            occurredAt: nowIso,
            payload: {
              session: { id: cashSessionId, openingFloat: 10_000 },
              cashMovementId: uuidv7(),
            },
          },
          {
            opId: uuidv7(),
            deviceSeq: 4,
            type: 'customer.create',
            payloadVersion: 1,
            branchId: tenant.branch.id,
            actorMemberId: tenant.memberId,
            occurredAt: nowIso,
            payload: {
              customer: { id: customerId, name: 'Ko Aung', creditLimit: 5000 },
            },
          },
        ],
      })
      .expect(200);
    expect(setupBatch.body.results.every((r: { status: string }) => r.status === 'APPLIED')).toBe(
      true,
    );

    // Scenario C1 + C6: Device A sells 4 on credit (4000 Ks), Device B sells 4 on credit (4000 Ks).
    // Stock goes 5 -> 1 -> -3 (NEGATIVE_STOCK), Customer balance goes 0 -> 4000 -> 8000 (CREDIT_LIMIT_EXCEEDED).
    const sale1Id = uuidv7();
    const sale1ItemId = uuidv7();
    const makeSaleOp = (deviceSeq: number, saleId: string, itemId: string, receiptNo: string) => ({
      opId: uuidv7(),
      deviceSeq,
      type: 'sale.complete',
      payloadVersion: 1,
      branchId: tenant.branch.id,
      actorMemberId: tenant.memberId,
      occurredAt: nowIso,
      payload: {
        sale: {
          id: saleId,
          receiptNumber: receiptNo,
          businessDate: today,
          customerId,
          cashSessionId,
          priceType: 'RETAIL',
          currencyCode: 'MMK',
          currencyExponent: 0,
          subtotal: 4000,
          lineDiscountTotal: 0,
          orderDiscountTotal: 0,
          taxTotal: 0,
          taxAdded: 0,
          roundingAmount: 0,
          total: 4000,
          paidTotal: 0,
          creditAmount: 4000,
          receiptSnapshot: { shopName: 'Test Shop', cashier: 'Owner' },
        },
        items: [
          {
            id: itemId,
            saleId,
            lineNo: 1,
            variantId,
            productUnitId: puId,
            productName: 'Water 1L',
            variantName: 'Default',
            unitName: 'Bottle',
            unitFactorMilli: 1000,
            qtyMilli: 4000,
            unitPrice: 1000,
            unitCostE4: 3_000_000,
            grossAmount: 4000,
            discountAmount: 0,
            orderDiscountShare: 0,
            taxRateBp: 0,
            taxInclusive: false,
            taxAmount: 0,
            netTotal: 4000,
          },
        ],
        discounts: [],
        payments: [],
        movementIds: [{ saleItemId: itemId, movementId: uuidv7() }],
        customerTransactionId: uuidv7(),
      },
    });

    const saleResA = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devA.syncEpoch,
        operations: [makeSaleOp(5, sale1Id, sale1ItemId, 'MAIN-D01-261230-0001')],
      })
      .expect(200);
    expect(saleResA.body.results[0].status).toBe('APPLIED');

    const saleResB = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devB.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devB.syncEpoch,
        operations: [makeSaleOp(1, uuidv7(), uuidv7(), 'MAIN-D02-261230-0001')],
      })
      .expect(200);
    expect(saleResB.body.results[0].status).toBe('APPLIED_WITH_CONFLICT');
    const cTypes = saleResB.body.results[0].conflicts.map((c: { type: string }) => c.type);
    expect(cTypes).toContain('NEGATIVE_STOCK');
    expect(cTypes).toContain('CREDIT_LIMIT_EXCEEDED');

    // Scenario C5: Return 3 then return 2 on a 4-item line -> second triggers OVER_RETURN.
    const makeReturnOp = (deviceSeq: number, qtyMilli: number, amount: number, retNo: string) => {
      const retId = uuidv7();
      return {
        opId: uuidv7(),
        deviceSeq,
        type: 'sale.return',
        payloadVersion: 1,
        branchId: tenant.branch.id,
        actorMemberId: tenant.memberId,
        occurredAt: nowIso,
        payload: {
          return: {
            id: retId,
            originalSaleId: sale1Id,
            returnNumber: retNo,
            reasonCode: 'DAMAGED',
            total: amount,
            creditReduction: amount,
            refundTotal: 0,
            cashSessionId,
          },
          items: [
            {
              id: uuidv7(),
              saleReturnId: retId,
              saleItemId: sale1ItemId,
              qtyMilli,
              amount,
              taxAmount: 0,
              restock: true,
              movementId: uuidv7(),
            },
          ],
          refunds: [],
          customerTransactionId: uuidv7(),
        },
      };
    };

    const ret1 = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devA.syncEpoch,
        operations: [makeReturnOp(6, 3000, 3000, 'RET-001')],
      })
      .expect(200);
    expect(ret1.body.results[0].status).toBe('APPLIED');

    const ret2 = await request(srv)
      .post('/v1/sync/push')
      .set({ ...bearer(devA.deviceToken), 'X-Sync-Protocol': '1' })
      .send({
        batchId: uuidv7(),
        syncEpoch: devA.syncEpoch,
        operations: [makeReturnOp(7, 2000, 2000, 'RET-002')],
      })
      .expect(200);
    expect(ret2.body.results[0].status).toBe('APPLIED_WITH_CONFLICT');
    expect(
      ret2.body.results[0].conflicts.some((c: { type: string }) => c.type === 'OVER_RETURN'),
    ).toBe(true);
  });

  it('enforces quarantine security (AP) and owner-only quarantine review (AQ)', async () => {
    const tenant = await registerTenant(ctx.app);
    const dev = await registerAndAuthDevice(tenant, 'Revoked POS');
    const srv = ctx.app.getHttpServer();

    // Active device cannot upload to quarantine -> 409 DEVICE_ACTIVE.
    const chActive = await request(srv)
      .post('/v1/auth/device-challenge')
      .send({ deviceId: dev.deviceId, purpose: 'QUARANTINE' })
      .expect(200);
    const ops = [
      {
        opId: uuidv7(),
        deviceSeq: 1,
        type: 'customer.create',
        payloadVersion: 1,
        branchId: tenant.branch.id,
        actorMemberId: tenant.memberId,
        occurredAt: new Date().toISOString(),
        payload: { customer: { id: uuidv7(), name: 'Quarantined Customer' } },
      },
    ];
    const digest = sha256Base64Url(canonicalJson(ops));
    const sigActive = await dev.key.sign(
      `pos-quarantine-v1\n${dev.deviceId}\n${chActive.body.nonce}\n${digest}`,
    );
    const activeErr = await request(srv)
      .post('/v1/sync/quarantine')
      .send({
        deviceId: dev.deviceId,
        nonce: chActive.body.nonce,
        signature: sigActive,
        operations: ops,
      })
      .expect(409);
    expect(activeErr.body.code).toBe('DEVICE_ACTIVE');

    // Revoke device.
    await request(srv)
      .post(`/v1/devices/${dev.deviceId}/revoke`)
      .set(bearer(tenant.token))
      .send({ reason: 'Stolen' })
      .expect(204);

    // Wrong purpose (TOKEN) challenge fails with 401 BAD_SIGNATURE.
    const chWrong = await request(srv)
      .post('/v1/auth/device-challenge')
      .send({ deviceId: dev.deviceId, purpose: 'TOKEN' })
      .expect(200);
    const sigWrong = await dev.key.sign(
      `pos-quarantine-v1\n${dev.deviceId}\n${chWrong.body.nonce}\n${digest}`,
    );
    await request(srv)
      .post('/v1/sync/quarantine')
      .send({
        deviceId: dev.deviceId,
        nonce: chWrong.body.nonce,
        signature: sigWrong,
        operations: ops,
      })
      .expect(401);

    // Valid QUARANTINE upload succeeds with 202 QUARANTINED.
    const chOk = await request(srv)
      .post('/v1/auth/device-challenge')
      .send({ deviceId: dev.deviceId, purpose: 'QUARANTINE' })
      .expect(200);
    const sigOk = await dev.key.sign(
      `pos-quarantine-v1\n${dev.deviceId}\n${chOk.body.nonce}\n${digest}`,
    );
    const qUp = await request(srv)
      .post('/v1/sync/quarantine')
      .send({ deviceId: dev.deviceId, nonce: chOk.body.nonce, signature: sigOk, operations: ops })
      .expect(202);
    expect(qUp.body.results[0].status).toBe('QUARANTINED');

    // Replaying the same nonce fails with 401 BAD_SIGNATURE.
    await request(srv)
      .post('/v1/sync/quarantine')
      .send({ deviceId: dev.deviceId, nonce: chOk.body.nonce, signature: sigOk, operations: ops })
      .expect(401);

    // Cannot restore device while quarantine has PENDING items (409 QUARANTINE_PENDING).
    const restoreBlocked = await request(srv)
      .post(`/v1/devices/${dev.deviceId}/restore`)
      .set(bearer(tenant.token))
      .send({ reason: 'Try early' })
      .expect(409);
    expect(restoreBlocked.body.code).toBe('QUARANTINE_PENDING');

    // Owner lists and applies quarantined operation.
    const qList = await request(srv)
      .get('/v1/sync/quarantine?decision=PENDING')
      .set(bearer(tenant.token))
      .expect(200);
    expect(qList.body.items).toHaveLength(1);
    const qId = qList.body.items[0].id as string;

    const decided = await request(srv)
      .post(`/v1/sync/quarantine/${qId}/decide`)
      .set(bearer(tenant.token))
      .send({ decision: 'APPLY' })
      .expect(200);
    expect(decided.body.decision).toBe('APPLIED');

    // Customer now exists in tenant catalog.
    const custList = await request(srv).get('/v1/customers').set(bearer(tenant.token)).expect(200);
    expect(
      custList.body.items.some((c: { name: string }) => c.name === 'Quarantined Customer'),
    ).toBe(true);

    // Now device restore succeeds!
    await request(srv)
      .post(`/v1/devices/${dev.deviceId}/restore`)
      .set(bearer(tenant.token))
      .send({ reason: 'Reviewed' })
      .expect(204);
  });
});
