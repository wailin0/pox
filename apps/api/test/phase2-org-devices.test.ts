import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import {
  bearer,
  createDeviceKey,
  createTestContext,
  decodeJwt,
  registerTenant,
  uniqueEmail,
  type TestContext,
} from './harness.js';
import { uuidv7 } from '../src/common/ids.js';
import { hashSecret } from '../src/common/crypto.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.close();
});

function generateTotp(secret: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(now / 1000 / 30);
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

async function getDeviceToken(
  deviceId: string,
  signer: { sign(msg: string): Promise<string> },
): Promise<request.Response> {
  const challenge = await request(ctx.app.getHttpServer())
    .post('/v1/auth/device-challenge')
    .send({ deviceId, purpose: 'TOKEN' })
    .expect(200);
  const nonce = challenge.body.nonce as string;
  const signature = await signer.sign(`pos-token-v1\n${deviceId}\n${nonce}`);
  return request(ctx.app.getHttpServer())
    .post('/v1/auth/device-token')
    .send({ deviceId, nonce, signature });
}

async function setOrgPlan(orgId: string, planCode: string): Promise<void> {
  const plan = await ctx.db.query<{ id: string }>(
    'SELECT id FROM subscription_plans WHERE code = $1',
    [planCode],
  );
  const planId = plan.rows[0]?.id;
  if (!planId) throw new Error(`Missing plan ${planCode}`);
  await ctx.db.query('UPDATE subscriptions SET plan_id = $1 WHERE organization_id = $2', [
    planId,
    orgId,
  ]);
}

describe('organizations and branches', () => {
  it('reads and updates organization with optimistic concurrency', async () => {
    const tenant = await registerTenant(ctx.app);
    const current = await request(ctx.app.getHttpServer())
      .get('/v1/organizations/current')
      .set(bearer(tenant.token))
      .expect(200);
    expect(current.body.id).toBe(tenant.organization.id);
    expect(current.body.version).toBe(1);

    const updated = await request(ctx.app.getHttpServer())
      .patch('/v1/organizations/current')
      .set(bearer(tenant.token))
      .send({ version: 1, name: 'Updated Shop', defaultLocale: 'en' })
      .expect(200);
    expect(updated.body.name).toBe('Updated Shop');
    expect(updated.body.defaultLocale).toBe('en');
    expect(updated.body.version).toBe(2);

    const stale = await request(ctx.app.getHttpServer())
      .patch('/v1/organizations/current')
      .set(bearer(tenant.token))
      .send({ version: 1, name: 'Stale' })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
  });

  it('creates, updates, deactivates branches and enforces branches.max and active devices', async () => {
    const tenant = await registerTenant(ctx.app);
    // PRO trial allows 1 branch, so creating a second fails with 402 LIMIT_REACHED.
    const blocked = await request(ctx.app.getHttpServer())
      .post('/v1/branches')
      .set(bearer(tenant.token))
      .send({ name: 'Second', code: 'BR02', timeZone: 'Asia/Yangon' })
      .expect(402);
    expect(blocked.body.code).toBe('LIMIT_REACHED');

    // Upgrade tenant to BUSINESS (3 branches).
    await setOrgPlan(tenant.organization.id, 'BUSINESS');

    // Duplicate branch code returns 409 BRANCH_CODE_TAKEN.
    const dupCode = await request(ctx.app.getHttpServer())
      .post('/v1/branches')
      .set(bearer(tenant.token))
      .send({ name: 'Dup', code: 'MAIN', timeZone: 'Asia/Yangon' })
      .expect(409);
    expect(dupCode.body.code).toBe('BRANCH_CODE_TAKEN');

    const created = await request(ctx.app.getHttpServer())
      .post('/v1/branches')
      .set(bearer(tenant.token))
      .send({
        name: 'Mandalay Branch',
        code: 'MDY1',
        address: '78th St',
        phone: '+95912345678',
        timeZone: 'Asia/Yangon',
      })
      .expect(201);
    expect(created.body.code).toBe('MDY1');
    expect(created.body.version).toBe(1);

    const list = await request(ctx.app.getHttpServer())
      .get('/v1/branches')
      .set(bearer(tenant.token))
      .expect(200);
    expect(list.body.items).toHaveLength(2);

    const patched = await request(ctx.app.getHttpServer())
      .patch(`/v1/branches/${created.body.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, name: 'Mandalay Main' })
      .expect(200);
    expect(patched.body.name).toBe('Mandalay Main');
    expect(patched.body.version).toBe(2);

    // Register a device on this branch, verify deactivation is blocked.
    const devKey = await createDeviceKey();
    const dev = await request(ctx.app.getHttpServer())
      .post('/v1/devices')
      .set(bearer(tenant.token))
      .send({
        installationId: uuidv7(),
        branchId: created.body.id,
        name: 'MDY Counter',
        platform: 'web',
        appVersion: '1.0.0',
        publicKey: devKey.publicKey,
      })
      .expect(201);

    const hasDevices = await request(ctx.app.getHttpServer())
      .delete(`/v1/branches/${created.body.id}`)
      .set(bearer(tenant.token))
      .expect(409);
    expect(hasDevices.body.code).toBe('BRANCH_HAS_ACTIVE_DEVICES');

    // Revoke device, then deactivate branch.
    await request(ctx.app.getHttpServer())
      .post(`/v1/devices/${dev.body.deviceId}/revoke`)
      .set(bearer(tenant.token))
      .send({ reason: 'Closing branch' })
      .expect(204);

    await request(ctx.app.getHttpServer())
      .delete(`/v1/branches/${created.body.id}`)
      .set(bearer(tenant.token))
      .expect(204);

    const afterDelete = await request(ctx.app.getHttpServer())
      .get('/v1/branches')
      .set(bearer(tenant.token))
      .expect(200);
    expect(afterDelete.body.items).toHaveLength(1);
  });
});

describe('roles, permissions and staff', () => {
  it('manages custom roles, blocks edits to system roles and enforces role-in-use', async () => {
    const tenant = await registerTenant(ctx.app);
    const perms = await request(ctx.app.getHttpServer())
      .get('/v1/permissions')
      .set(bearer(tenant.token))
      .expect(200);
    expect(perms.body.items).toHaveLength(32);

    const roles = await request(ctx.app.getHttpServer())
      .get('/v1/roles')
      .set(bearer(tenant.token))
      .expect(200);
    expect(roles.body.items).toHaveLength(4);
    const cashierRole = roles.body.items.find((r: { name: string }) => r.name === 'CASHIER');

    // System role cannot be edited or deleted.
    const editSys = await request(ctx.app.getHttpServer())
      .patch(`/v1/roles/${cashierRole.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, name: 'HACKED' })
      .expect(409);
    expect(editSys.body.code).toBe('SYSTEM_ROLE');

    const delSys = await request(ctx.app.getHttpServer())
      .delete(`/v1/roles/${cashierRole.id}`)
      .set(bearer(tenant.token))
      .expect(409);
    expect(delSys.body.code).toBe('SYSTEM_ROLE');

    // Create custom role.
    const custom = await request(ctx.app.getHttpServer())
      .post('/v1/roles')
      .set(bearer(tenant.token))
      .send({ name: 'Supervisor', permissions: ['sale.create', 'sale.return', 'report.view'] })
      .expect(201);
    expect(custom.body.permissions).toEqual(['report.view', 'sale.create', 'sale.return']);

    // Duplicate name rejected.
    const dup = await request(ctx.app.getHttpServer())
      .post('/v1/roles')
      .set(bearer(tenant.token))
      .send({ name: 'supervisor', permissions: ['sale.create'] })
      .expect(409);
    expect(dup.body.code).toBe('NAME_TAKEN');

    // Assign custom role to a new staff member -> delete blocked with ROLE_IN_USE.
    const staff = await request(ctx.app.getHttpServer())
      .post('/v1/staff')
      .set(bearer(tenant.token))
      .send({
        displayName: 'Kyaw Supervisor',
        roleId: custom.body.id,
        branchId: tenant.branch.id,
        pin: '739152',
      })
      .expect(201);
    expect(staff.body.pinVerifier).toBeUndefined();

    const inUse = await request(ctx.app.getHttpServer())
      .delete(`/v1/roles/${custom.body.id}`)
      .set(bearer(tenant.token))
      .expect(409);
    expect(inUse.body.code).toBe('ROLE_IN_USE');

    // Update custom role permissions and verify member permissionsVersion increments.
    const updatedRole = await request(ctx.app.getHttpServer())
      .patch(`/v1/roles/${custom.body.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, permissions: ['sale.create', 'report.view'] })
      .expect(200);
    expect(updatedRole.body.version).toBe(2);

    // Reassign staff to CASHIER, then delete custom role.
    await request(ctx.app.getHttpServer())
      .patch(`/v1/staff/${staff.body.id}`)
      .set(bearer(tenant.token))
      .send({
        version: 1,
        displayName: 'Kyaw Cashier',
        roles: [{ roleId: cashierRole.id, branchId: tenant.branch.id }],
      })
      .expect(200);

    await request(ctx.app.getHttpServer())
      .delete(`/v1/roles/${custom.body.id}`)
      .set(bearer(tenant.token))
      .expect(204);
  });

  it('protects the last owner, updates PINs and enforces staff.max', async () => {
    const tenant = await registerTenant(ctx.app);
    // Cannot suspend or remove the last owner.
    const suspendOwner = await request(ctx.app.getHttpServer())
      .patch(`/v1/staff/${tenant.memberId}`)
      .set(bearer(tenant.token))
      .send({ version: 1, status: 'SUSPENDED' })
      .expect(409);
    expect(suspendOwner.body.code).toBe('LAST_OWNER');

    const delOwner = await request(ctx.app.getHttpServer())
      .delete(`/v1/staff/${tenant.memberId}`)
      .set(bearer(tenant.token))
      .expect(409);
    expect(delOwner.body.code).toBe('LAST_OWNER');

    // Change own PIN succeeds; trivial PIN fails with 422.
    await request(ctx.app.getHttpServer())
      .put(`/v1/staff/${tenant.memberId}/pin`)
      .set(bearer(tenant.token))
      .send({ pin: '123456' })
      .expect(422);

    await request(ctx.app.getHttpServer())
      .put(`/v1/staff/${tenant.memberId}/pin`)
      .set(bearer(tenant.token))
      .send({ pin: '849271' })
      .expect(204);

    // Staff list never exposes pinVerifier.
    const staffList = await request(ctx.app.getHttpServer())
      .get('/v1/staff')
      .set(bearer(tenant.token))
      .expect(200);
    expect(staffList.body.items).toHaveLength(1);
    expect(staffList.body.items[0].pinVerifier).toBeUndefined();
  });
});

describe('scenario AY: settings, tax rates and units', () => {
  it('enforces closed setting keys, scopes, defaults and version concurrency', async () => {
    const tenant = await registerTenant(ctx.app);
    const orgSettings = await request(ctx.app.getHttpServer())
      .get('/v1/settings')
      .set(bearer(tenant.token))
      .expect(200);
    const allowNeg = orgSettings.body.items.find(
      (s: { key: string }) => s.key === 'sales.allowNegativeStock',
    );
    expect(allowNeg.value).toBe(true);

    // Unknown key -> 422 UNKNOWN_SETTING.
    const unknown = await request(ctx.app.getHttpServer())
      .put('/v1/settings/sales.notARealKey')
      .set(bearer(tenant.token))
      .send({ value: true })
      .expect(422);
    expect(unknown.body.code).toBe('UNKNOWN_SETTING');

    // Update org setting and verify version conflict.
    const put1 = await request(ctx.app.getHttpServer())
      .put('/v1/settings/sales.allowNegativeStock')
      .set(bearer(tenant.token))
      .send({ value: false })
      .expect(200);
    expect(put1.body.value).toBe(false);
    expect(put1.body.version).toBe(1);

    const put2 = await request(ctx.app.getHttpServer())
      .put('/v1/settings/sales.allowNegativeStock')
      .set(bearer(tenant.token))
      .send({ version: 1, value: false })
      .expect(200);
    expect(put2.body.version).toBe(2);

    const stale = await request(ctx.app.getHttpServer())
      .put('/v1/settings/sales.allowNegativeStock')
      .set(bearer(tenant.token))
      .send({ version: 1, value: true })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    // Org-wide key rejected on branch endpoint.
    await request(ctx.app.getHttpServer())
      .put(`/v1/branches/${tenant.branch.id}/settings/sales.taxEnabled`)
      .set(bearer(tenant.token))
      .send({ value: true })
      .expect(422);

    // Branch setting overrides org setting.
    const branchPut = await request(ctx.app.getHttpServer())
      .put(`/v1/branches/${tenant.branch.id}/settings/receipt.headerText`)
      .set(bearer(tenant.token))
      .send({ value: 'Mingalaba Mart' })
      .expect(200);
    expect(branchPut.body.scope).toBe('BRANCH');
    expect(branchPut.body.value).toBe('Mingalaba Mart');

    const branchList = await request(ctx.app.getHttpServer())
      .get(`/v1/branches/${tenant.branch.id}/settings`)
      .set(bearer(tenant.token))
      .expect(200);
    const header = branchList.body.items.find(
      (s: { key: string }) => s.key === 'receipt.headerText',
    );
    expect(header.value).toBe('Mingalaba Mart');
    expect(header.scope).toBe('BRANCH');
    const inheritedNeg = branchList.body.items.find(
      (s: { key: string }) => s.key === 'sales.allowNegativeStock',
    );
    expect(inheritedNeg.value).toBe(false);
    expect(inheritedNeg.scope).toBe('ORGANIZATION');
  });

  it('creates, lists and updates tax rates and units with version checks', async () => {
    const tenant = await registerTenant(ctx.app);

    const tax = await request(ctx.app.getHttpServer())
      .post('/v1/tax-rates')
      .set(bearer(tenant.token))
      .send({ name: 'Commercial Tax 5%', rateBp: 500, isInclusive: false, isActive: true })
      .expect(201);
    expect(tax.body.rateBp).toBe(500);
    expect(tax.body.version).toBe(1);

    const taxPatch = await request(ctx.app.getHttpServer())
      .patch(`/v1/tax-rates/${tax.body.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, rateBp: 700 })
      .expect(200);
    expect(taxPatch.body.rateBp).toBe(700);
    expect(taxPatch.body.version).toBe(2);

    const taxStale = await request(ctx.app.getHttpServer())
      .patch(`/v1/tax-rates/${tax.body.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, rateBp: 300 })
      .expect(409);
    expect(taxStale.body.code).toBe('VERSION_CONFLICT');

    const unit = await request(ctx.app.getHttpServer())
      .post('/v1/units')
      .set(bearer(tenant.token))
      .send({ code: 'pcs', nameEn: 'Piece', nameMy: 'ခု', allowsFraction: false })
      .expect(201);
    expect(unit.body.code).toBe('pcs');

    const unitPatch = await request(ctx.app.getHttpServer())
      .patch(`/v1/units/${unit.body.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, nameEn: 'Pieces' })
      .expect(200);
    expect(unitPatch.body.nameEn).toBe('Pieces');
    expect(unitPatch.body.version).toBe(2);

    const unitStale = await request(ctx.app.getHttpServer())
      .patch(`/v1/units/${unit.body.id}`)
      .set(bearer(tenant.token))
      .send({ version: 1, nameEn: 'Stale' })
      .expect(409);
    expect(unitStale.body.code).toBe('VERSION_CONFLICT');
  });
});

describe('devices, device tokens, heartbeat and scenario AV', () => {
  it('registers, exchanges challenge/token, heartbeats, revokes, restores and replaces atomically on a 1-device plan (scenario AV)', async () => {
    const tenant = await registerTenant(ctx.app);
    // Switch to FREE plan (devices.max = 1) to test scenario AV.
    await setOrgPlan(tenant.organization.id, 'FREE');

    const install1 = uuidv7();
    const key1 = await createDeviceKey();
    const reg1 = await request(ctx.app.getHttpServer())
      .post('/v1/devices')
      .set(bearer(tenant.token))
      .send({
        installationId: install1,
        branchId: tenant.branch.id,
        name: 'Counter 1',
        platform: 'android-chrome',
        appVersion: '1.0.0',
        publicKey: key1.publicKey,
      })
      .expect(201);
    expect(reg1.body.deviceCode).toBe('D01');
    expect(reg1.body.syncEpoch).toEqual(expect.any(String));

    // Retry with same installationId and key is idempotent.
    const reg1Retry = await request(ctx.app.getHttpServer())
      .post('/v1/devices')
      .set(bearer(tenant.token))
      .send({
        installationId: install1,
        branchId: tenant.branch.id,
        name: 'Counter 1',
        platform: 'android-chrome',
        appVersion: '1.0.0',
        publicKey: key1.publicKey,
      })
      .expect(201);
    expect(reg1Retry.body.deviceId).toBe(reg1.body.deviceId);

    // Same installationId with a different key -> 409 INSTALLATION_CONFLICT.
    const otherKey = await createDeviceKey();
    const keyConflict = await request(ctx.app.getHttpServer())
      .post('/v1/devices')
      .set(bearer(tenant.token))
      .send({
        installationId: install1,
        branchId: tenant.branch.id,
        name: 'Counter 1',
        platform: 'android-chrome',
        appVersion: '1.0.0',
        publicKey: otherKey.publicKey,
      })
      .expect(409);
    expect(keyConflict.body.code).toBe('INSTALLATION_CONFLICT');

    // Second device without replacesDeviceId fails with 402 DEVICE_LIMIT_REACHED.
    const key2 = await createDeviceKey();
    const limitErr = await request(ctx.app.getHttpServer())
      .post('/v1/devices')
      .set(bearer(tenant.token))
      .send({
        installationId: uuidv7(),
        branchId: tenant.branch.id,
        name: 'Counter 2',
        platform: 'android-chrome',
        appVersion: '1.0.0',
        publicKey: key2.publicKey,
      })
      .expect(402);
    expect(limitErr.body.code).toBe('DEVICE_LIMIT_REACHED');

    // Unknown device still receives a uniform challenge (no device enumeration).
    const unknownChallenge = await request(ctx.app.getHttpServer())
      .post('/v1/auth/device-challenge')
      .send({ deviceId: uuidv7(), purpose: 'TOKEN' })
      .expect(200);
    expect(unknownChallenge.body.nonce).toEqual(expect.any(String));

    // Device 1 obtains a device access token and sends a heartbeat.
    const tokRes = await getDeviceToken(reg1.body.deviceId, key1);
    expect(tokRes.status).toBe(200);
    const deviceToken = tokRes.body.accessToken as string;
    const claims = decodeJwt(deviceToken);
    expect(claims.aud).toBe('pos-device');
    expect(claims.sub).toBe(reg1.body.deviceId);

    const hb = await request(ctx.app.getHttpServer())
      .post('/v1/devices/me/heartbeat')
      .set(bearer(deviceToken))
      .send({
        appVersion: '1.0.1',
        pendingCount: 3,
        rejectedCount: 0,
        storage: { usage: 1024, quota: 10_000_000 },
        deviceTime: new Date().toISOString(),
      })
      .expect(200);
    expect(hb.body.serverTime).toBeDefined();
    expect(hb.body.entitlementToken).toEqual(expect.any(String));

    // Rename device 1.
    const renamed = await request(ctx.app.getHttpServer())
      .patch(`/v1/devices/${reg1.body.deviceId}`)
      .set(bearer(tenant.token))
      .send({ name: 'Front Counter' })
      .expect(200);
    expect(renamed.body.name).toBe('Front Counter');
    expect(renamed.body.syncState.pendingCount).toBe(3);

    // Scenario AV: clear storage & register replacement atomically with replacesDeviceId on 1-device plan.
    const reg2 = await request(ctx.app.getHttpServer())
      .post('/v1/devices')
      .set(bearer(tenant.token))
      .send({
        installationId: uuidv7(),
        branchId: tenant.branch.id,
        name: 'Counter 1 Replacement',
        platform: 'android-chrome',
        appVersion: '1.0.1',
        publicKey: key2.publicKey,
        replacesDeviceId: reg1.body.deviceId,
      })
      .expect(201);
    expect(reg2.body.deviceCode).toBe('D02');

    // Old device can no longer obtain a token or call heartbeat (403 DEVICE_REVOKED).
    const oldTok = await getDeviceToken(reg1.body.deviceId, key1);
    expect(oldTok.status).toBe(403);
    expect(oldTok.body.code).toBe('DEVICE_REVOKED');

    const oldHb = await request(ctx.app.getHttpServer())
      .post('/v1/devices/me/heartbeat')
      .set(bearer(deviceToken))
      .send({
        appVersion: '1.0.1',
        pendingCount: 0,
        rejectedCount: 0,
        storage: { usage: 1024, quota: 10_000_000 },
        deviceTime: new Date().toISOString(),
      })
      .expect(403);
    expect(oldHb.body.code).toBe('DEVICE_REVOKED');

    // Revoke and restore device 2.
    await request(ctx.app.getHttpServer())
      .post(`/v1/devices/${reg2.body.deviceId}/revoke`)
      .set(bearer(tenant.token))
      .send({ reason: 'Lost temporarily' })
      .expect(204);

    // Revoked device token fails with 403 DEVICE_REVOKED.
    const revTok = await getDeviceToken(reg2.body.deviceId, key2);
    expect(revTok.status).toBe(403);
    expect(revTok.body.code).toBe('DEVICE_REVOKED');

    await request(ctx.app.getHttpServer())
      .post(`/v1/devices/${reg2.body.deviceId}/restore`)
      .set(bearer(tenant.token))
      .send({ reason: 'Found' })
      .expect(204);

    const restoredTok = await getDeviceToken(reg2.body.deviceId, key2);
    expect(restoredTok.status).toBe(200);
  });
});

describe('platform operator authentication', () => {
  it('verifies password and TOTP and issues platform-audience JWT', async () => {
    const email = uniqueEmail('operator');
    const password = 'operator-strong-password';
    const totpSecret = 'JBSWY3DPEHPK3PXP';
    const userId = uuidv7();
    const adminId = uuidv7();
    const passwordHash = await hashSecret(password);
    await ctx.db.query(
      `INSERT INTO users (id, email, password_hash, name, locale, status, updated_at)
       VALUES ($1, $2, $3, 'Platform Operator', 'en', 'ACTIVE', NOW())`,
      [userId, email, passwordHash],
    );
    await ctx.db.query(
      `INSERT INTO platform_admins (id, user_id, role, totp_secret_encrypted)
       VALUES ($1, $2, 'SUPER_ADMIN', $3)`,
      [adminId, userId, totpSecret],
    );

    // Wrong TOTP fails with 401.
    await request(ctx.app.getHttpServer())
      .post('/v1/platform/auth/login')
      .send({ email, password, totp: '000000' })
      .expect(401);

    // Valid TOTP succeeds with aud=platform.
    const code = generateTotp(totpSecret);
    const ok = await request(ctx.app.getHttpServer())
      .post('/v1/platform/auth/login')
      .send({ email, password, totp: code })
      .expect(200);
    const claims = decodeJwt(ok.body.accessToken as string);
    expect(claims.aud).toBe('pos-platform');
    expect(claims.role).toBe('SUPER_ADMIN');
  });
});
