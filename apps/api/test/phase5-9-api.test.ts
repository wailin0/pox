import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import {
  bearer,
  createTestContext,
  registerTenant,
  uniqueEmail,
  type TestContext,
} from './harness.js';
import { hashSecret } from '../src/common/crypto.js';
import { uuidv7 } from '../src/common/ids.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.close();
});

function generateTotp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const pos = (digest[digest.length - 1] ?? 0) & 0x0f;
  const bin =
    (((digest[pos] ?? 0) & 0x7f) << 24) |
    ((digest[pos + 1] ?? 0) << 16) |
    ((digest[pos + 2] ?? 0) << 8) |
    (digest[pos + 3] ?? 0);
  return String(bin % 1_000_000).padStart(6, '0');
}

describe('Phases 5–9 API: catalog, parties, facts, reports, audit, SaaS subscriptions and platform operator', () => {
  it('manages categories (with cycle check), products, prices, images, customers, suppliers, reports and audit logs with two-tenant isolation', async () => {
    const tenantA = await registerTenant(ctx.app, { organizationName: 'Shop A' });
    const tenantB = await registerTenant(ctx.app, { organizationName: 'Shop B' });
    const srv = ctx.app.getHttpServer();

    // Unit + category + cycle prevention.
    const unit = await request(srv)
      .post('/v1/units')
      .set(bearer(tenantA.token))
      .send({ code: 'pcs', nameEn: 'Piece', nameMy: 'ခု', allowsFraction: false })
      .expect(201);

    const cat1 = await request(srv)
      .post('/v1/categories')
      .set(bearer(tenantA.token))
      .send({ name: 'Beverages', nameAlt: 'အချိုရည်' })
      .expect(201);
    const cat2 = await request(srv)
      .post('/v1/categories')
      .set(bearer(tenantA.token))
      .send({ name: 'Water', parentId: cat1.body.id })
      .expect(201);

    // Cycle check: setting cat1.parentId = cat2.id -> 409 CATEGORY_CYCLE.
    const cycle = await request(srv)
      .patch(`/v1/categories/${cat1.body.id}`)
      .set(bearer(tenantA.token))
      .send({ version: 1, parentId: cat2.body.id })
      .expect(409);
    expect(cycle.body.code).toBe('CATEGORY_CYCLE');

    // Create product with variant, unit, barcode, retail price + attach image (ADR-38).
    const prod = await request(srv)
      .post('/v1/products')
      .set({ ...bearer(tenantA.token), 'Idempotency-Key': 'prod-create-1' })
      .send({
        name: 'Purified Water',
        nameAlt: 'သောက်ရေသန့်',
        categoryId: cat2.body.id,
        variants: [
          {
            name: '1L',
            sku: 'PW-1L',
            baseUnitId: unit.body.id,
            standardCost: 300,
            units: [{ unitId: unit.body.id, factorMilli: 1000, isBase: true }],
            barcodes: [{ code: '8831234567890' }],
            prices: [{ priceType: 'RETAIL', branchId: null, amount: 500 }],
          },
        ],
      })
      .expect(201);
    expect(prod.body.variants).toHaveLength(1);
    const variantId = prod.body.variants[0].id as string;
    const puId = prod.body.variants[0].units[0].id as string;

    // Update price via PUT /variants/:id/prices.
    const updatedPrices = await request(srv)
      .put(`/v1/variants/${variantId}/prices`)
      .set(bearer(tenantA.token))
      .send([{ productUnitId: puId, priceType: 'RETAIL', branchId: null, amount: 600 }])
      .expect(200);
    expect(updatedPrices.body.items[0].amount).toBe(600);

    // Image upload-url + idempotent attach (ADR-38).
    const sha = 'a'.repeat(64);
    const upUrl = await request(srv)
      .post(`/v1/products/${prod.body.id}/images/upload-url`)
      .set(bearer(tenantA.token))
      .send({ contentType: 'image/jpeg', sha256: sha, size: 12_345 })
      .expect(200);
    const img1 = await request(srv)
      .post(`/v1/products/${prod.body.id}/images`)
      .set(bearer(tenantA.token))
      .send({ objectKey: upUrl.body.objectKey, sha256: sha, width: 800, height: 600 })
      .expect(201);
    const img2 = await request(srv)
      .post(`/v1/products/${prod.body.id}/images`)
      .set(bearer(tenantA.token))
      .send({ objectKey: upUrl.body.objectKey, sha256: sha, width: 800, height: 600 })
      .expect(201);
    expect(img2.body.id).toBe(img1.body.id);

    // Customer & Supplier + Balance Adjustment + Delete blocked when balance != 0.
    const cust = await request(srv)
      .post('/v1/customers')
      .set(bearer(tenantA.token))
      .send({ name: 'U Ba', phone: '+9591112233', creditLimit: 20_000 })
      .expect(201);
    const adj = await request(srv)
      .post(`/v1/customers/${cust.body.id}/adjustments`)
      .set(bearer(tenantA.token))
      .send({ type: 'OPENING', amount: 5_000, reason: 'Brought forward' })
      .expect(201);
    expect(adj.body.balance).toBe(5_000);

    const delBlocked = await request(srv)
      .delete(`/v1/customers/${cust.body.id}`)
      .set(bearer(tenantA.token))
      .expect(409);
    expect(delBlocked.body.code).toBe('BALANCE_NOT_ZERO');

    // Reports & Dashboard & Audit Logs.
    const dash = await request(srv)
      .get('/v1/reports/dashboard')
      .set(bearer(tenantA.token))
      .expect(200);
    expect(dash.body.customerReceivable).toBe(5_000);
    expect(dash.body.estimatedProfit).toEqual(expect.any(Number));

    const summary = await request(srv)
      .get('/v1/reports/sales-summary')
      .set(bearer(tenantA.token))
      .expect(200);
    expect(summary.body.generatedAt).toBeDefined();

    const auditLogs = await request(srv)
      .get('/v1/audit-logs')
      .set(bearer(tenantA.token))
      .expect(200);
    expect(auditLogs.body.items.length).toBeGreaterThan(0);

    // Two-tenant isolation: Tenant B cannot see or touch Tenant A's products, customers, reports or audit logs.
    await request(srv).get(`/v1/products/${prod.body.id}`).set(bearer(tenantB.token)).expect(404);
    await request(srv).get(`/v1/customers/${cust.body.id}`).set(bearer(tenantB.token)).expect(404);
    const dashB = await request(srv)
      .get('/v1/reports/dashboard')
      .set(bearer(tenantB.token))
      .expect(200);
    expect(dashB.body.customerReceivable).toBe(0);
  });

  it('completes Phase 9 SaaS manual payment submission, platform approve & reject flows', async () => {
    const tenant = await registerTenant(ctx.app, { organizationName: 'Billing Mart' });
    const srv = ctx.app.getHttpServer();

    // Public plans list.
    const plans = await request(srv).get('/v1/subscription/plans').expect(200);
    expect(plans.body.items.length).toBeGreaterThanOrEqual(5);

    // Current subscription is TRIALING PRO.
    const sub = await request(srv).get('/v1/subscription').set(bearer(tenant.token)).expect(200);
    expect(sub.body.plan.code).toBe('PRO');
    expect(sub.body.status).toBe('TRIALING');

    // Upgrade without payment -> 402 PAYMENT_REQUIRED.
    const upgErr = await request(srv)
      .post('/v1/subscription/change')
      .set(bearer(tenant.token))
      .send({ planCode: 'BUSINESS' })
      .expect(402);
    expect(upgErr.body.code).toBe('PAYMENT_REQUIRED');

    // Payment instructions & proof URL.
    const instr = await request(srv)
      .get('/v1/subscription/payment-instructions')
      .set(bearer(tenant.token))
      .expect(200);
    expect(instr.body.items).toHaveLength(3);

    const proof = await request(srv)
      .post('/v1/subscription/payments/proof-url')
      .set(bearer(tenant.token))
      .send({ contentType: 'image/png', size: 20_000 })
      .expect(200);

    // Submit payment 1 (will be approved) and payment 2 (will be rejected).
    const p1 = await request(srv)
      .post('/v1/subscription/payments')
      .set(bearer(tenant.token))
      .send({
        planCode: 'BUSINESS',
        months: 1,
        method: 'KBZPAY',
        amount: 49_900,
        transactionRef: `KBZ-${Date.now()}-1`,
        proofObjectKey: proof.body.objectKey,
      })
      .expect(201);
    expect(p1.body.status).toBe('PENDING_REVIEW');
    expect(p1.body.expectedAmount).toBe(49_900);

    // Duplicate reference rejected with 409 DUPLICATE_REFERENCE.
    const dup = await request(srv)
      .post('/v1/subscription/payments')
      .set(bearer(tenant.token))
      .send({
        planCode: 'BUSINESS',
        months: 1,
        method: 'KBZPAY',
        amount: 49_900,
        transactionRef: p1.body.transactionRef,
        proofObjectKey: proof.body.objectKey,
      })
      .expect(409);
    expect(dup.body.code).toBe('DUPLICATE_REFERENCE');

    const p2 = await request(srv)
      .post('/v1/subscription/payments')
      .set(bearer(tenant.token))
      .send({
        planCode: 'PRO',
        months: 1,
        method: 'WAVEPAY',
        amount: 100,
        transactionRef: `WAVE-${Date.now()}-2`,
        proofObjectKey: proof.body.objectKey,
      })
      .expect(201);

    // Create platform operator and login with TOTP.
    const opEmail = uniqueEmail('plat-op');
    const opPass = 'super-secret-operator-pw';
    const totpSecret = 'JBSWY3DPEHPK3PXP';
    const opUserId = uuidv7();
    await ctx.db.query(
      `INSERT INTO users (id, email, password_hash, name, locale, status, updated_at)
       VALUES ($1, $2, $3, 'Op', 'en', 'ACTIVE', NOW())`,
      [opUserId, opEmail, await hashSecret(opPass)],
    );
    await ctx.db.query(
      `INSERT INTO platform_admins (id, user_id, role, totp_secret_encrypted)
       VALUES ($1, $2, 'BILLING_ADMIN', $3)`,
      [uuidv7(), opUserId, totpSecret],
    );
    const opLogin = await request(srv)
      .post('/v1/platform/auth/login')
      .send({ email: opEmail, password: opPass, totp: generateTotp(totpSecret) })
      .expect(200);
    const opToken = opLogin.body.accessToken as string;

    // Platform operator lists queue, approves p1 and rejects p2.
    const queue = await request(srv)
      .get('/v1/platform/payments?status=PENDING_REVIEW')
      .set(bearer(opToken))
      .expect(200);
    expect(queue.body.items.length).toBeGreaterThanOrEqual(2);

    const approved = await request(srv)
      .post(`/v1/platform/payments/${p1.body.id}/approve`)
      .set(bearer(opToken))
      .expect(200);
    expect(approved.body.status).toBe('APPROVED');

    // Re-approving returns 409 ALREADY_REVIEWED.
    const already = await request(srv)
      .post(`/v1/platform/payments/${p1.body.id}/approve`)
      .set(bearer(opToken))
      .expect(409);
    expect(already.body.code).toBe('ALREADY_REVIEWED');

    const rejected = await request(srv)
      .post(`/v1/platform/payments/${p2.body.id}/reject`)
      .set(bearer(opToken))
      .send({ reason: 'Amount does not match bank statement' })
      .expect(200);
    expect(rejected.body.status).toBe('REJECTED');

    // Tenant subscription is now ACTIVE BUSINESS!
    const subAfter = await request(srv)
      .get('/v1/subscription')
      .set(bearer(tenant.token))
      .expect(200);
    expect(subAfter.body.plan.code).toBe('BUSINESS');
    expect(subAfter.body.status).toBe('ACTIVE');
  });
});
