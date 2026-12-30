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
import { uuidv7 } from '../src/common/ids.js';

let ctx: TestContext;
let tenantA: RegisteredTenant;
let tenantB: RegisteredTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  tenantA = await registerTenant(ctx.app, {
    organizationName: 'Tenant A Mart',
    branchName: 'A Main',
    branchCode: 'AMAIN',
  });
  tenantB = await registerTenant(ctx.app, {
    organizationName: 'Tenant B Mart',
    branchName: 'B Main',
    branchCode: 'BMAIN',
  });
}, 120_000);

afterAll(async () => {
  await ctx.close();
});

describe('Phase 2 two-tenant isolation across every endpoint', () => {
  it('isolates organizations, branches, staff, roles, settings, tax rates, units and devices', async () => {
    const srv = ctx.app.getHttpServer();

    // Seed resources in Tenant A.
    const roleA = await request(srv)
      .post('/v1/roles')
      .set(bearer(tenantA.token))
      .send({ name: 'A Custom', permissions: ['sale.create'] })
      .expect(201);

    const staffA = await request(srv)
      .post('/v1/staff')
      .set(bearer(tenantA.token))
      .send({
        displayName: 'A Cashier',
        roleId: roleA.body.id,
        branchId: tenantA.branch.id,
        pin: '648291',
      })
      .expect(201);

    const taxA = await request(srv)
      .post('/v1/tax-rates')
      .set(bearer(tenantA.token))
      .send({ name: 'A Tax', rateBp: 500, isInclusive: false })
      .expect(201);

    const unitA = await request(srv)
      .post('/v1/units')
      .set(bearer(tenantA.token))
      .send({ code: 'boxA', nameEn: 'Box A', allowsFraction: false })
      .expect(201);

    const keyA = await createDeviceKey();
    const deviceA = await request(srv)
      .post('/v1/devices')
      .set(bearer(tenantA.token))
      .send({
        installationId: uuidv7(),
        branchId: tenantA.branch.id,
        name: 'A Device',
        platform: 'web',
        appVersion: '1.0.0',
        publicKey: keyA.publicKey,
      })
      .expect(201);

    const keyB = await createDeviceKey();
    const deviceB = await request(srv)
      .post('/v1/devices')
      .set(bearer(tenantB.token))
      .send({
        installationId: uuidv7(),
        branchId: tenantB.branch.id,
        name: 'B Device',
        platform: 'web',
        appVersion: '1.0.0',
        publicKey: keyB.publicKey,
      })
      .expect(201);

    // 1. Organizations: Tenant B sees only Tenant B.
    const orgB = await request(srv)
      .get('/v1/organizations/current')
      .set(bearer(tenantB.token))
      .expect(200);
    expect(orgB.body.id).toBe(tenantB.organization.id);

    // 2. Branches: Tenant B cannot list, patch or delete Tenant A's branch.
    const branchesB = await request(srv).get('/v1/branches').set(bearer(tenantB.token)).expect(200);
    expect(branchesB.body.items.map((b: { id: string }) => b.id)).toEqual([tenantB.branch.id]);

    await request(srv)
      .patch(`/v1/branches/${tenantA.branch.id}`)
      .set(bearer(tenantB.token))
      .send({ version: 1, name: 'Hijack' })
      .expect(404);

    await request(srv)
      .delete(`/v1/branches/${tenantA.branch.id}`)
      .set(bearer(tenantB.token))
      .expect(404);

    // 3. Staff: Tenant B cannot list, patch, set PIN, remove, or assign Tenant A's role/branch.
    const staffListB = await request(srv).get('/v1/staff').set(bearer(tenantB.token)).expect(200);
    expect(staffListB.body.items.map((m: { id: string }) => m.id)).toEqual([tenantB.memberId]);

    await request(srv)
      .patch(`/v1/staff/${staffA.body.id}`)
      .set(bearer(tenantB.token))
      .send({ version: 1, displayName: 'Hijack' })
      .expect(404);

    await request(srv)
      .put(`/v1/staff/${staffA.body.id}/pin`)
      .set(bearer(tenantB.token))
      .send({ pin: '938472' })
      .expect(404);

    await request(srv).delete(`/v1/staff/${staffA.body.id}`).set(bearer(tenantB.token)).expect(404);

    await request(srv)
      .post('/v1/staff')
      .set(bearer(tenantB.token))
      .send({ displayName: 'Cross', roleId: roleA.body.id, pin: '729184' })
      .expect(422);

    await request(srv)
      .post('/v1/staff/invitations')
      .set(bearer(tenantB.token))
      .send({ emailOrPhone: 'cross@example.com', roleId: roleA.body.id })
      .expect(422);

    // 4. Roles: Tenant B cannot see, edit or delete Tenant A's custom role.
    const rolesB = await request(srv).get('/v1/roles').set(bearer(tenantB.token)).expect(200);
    expect(rolesB.body.items.some((r: { id: string }) => r.id === roleA.body.id)).toBe(false);

    await request(srv)
      .patch(`/v1/roles/${roleA.body.id}`)
      .set(bearer(tenantB.token))
      .send({ version: 1, name: 'Hijack' })
      .expect(404);

    await request(srv).delete(`/v1/roles/${roleA.body.id}`).set(bearer(tenantB.token)).expect(404);

    // 5. Settings: Tenant B cannot read/write Tenant A's branch settings or role discount limit.
    await request(srv)
      .get(`/v1/branches/${tenantA.branch.id}/settings`)
      .set(bearer(tenantB.token))
      .expect(404);

    await request(srv)
      .put(`/v1/branches/${tenantA.branch.id}/settings/receipt.headerText`)
      .set(bearer(tenantB.token))
      .send({ value: 'Hijack' })
      .expect(404);

    await request(srv)
      .put(`/v1/settings/sales.discountLimit.${roleA.body.id}`)
      .set(bearer(tenantB.token))
      .send({ value: 500 })
      .expect(422);

    // 6. Tax rates & units: Tenant B cannot list or patch Tenant A's records.
    const taxesB = await request(srv).get('/v1/tax-rates').set(bearer(tenantB.token)).expect(200);
    expect(taxesB.body.items).toHaveLength(0);

    await request(srv)
      .patch(`/v1/tax-rates/${taxA.body.id}`)
      .set(bearer(tenantB.token))
      .send({ version: 1, rateBp: 100 })
      .expect(404);

    const unitsB = await request(srv).get('/v1/units').set(bearer(tenantB.token)).expect(200);
    expect(unitsB.body.items).toHaveLength(0);

    await request(srv)
      .patch(`/v1/units/${unitA.body.id}`)
      .set(bearer(tenantB.token))
      .send({ version: 1, nameEn: 'Hijack' })
      .expect(404);

    // 7. Devices: Tenant B cannot register on Tenant A's branch, list, rename, revoke, restore or replace Tenant A's device.
    const devListB = await request(srv).get('/v1/devices').set(bearer(tenantB.token)).expect(200);
    expect(devListB.body.items.map((d: { id: string }) => d.id)).toEqual([deviceB.body.deviceId]);

    const extraKey = await createDeviceKey();
    await request(srv)
      .post('/v1/devices')
      .set(bearer(tenantB.token))
      .send({
        installationId: uuidv7(),
        branchId: tenantA.branch.id,
        name: 'Cross Branch',
        platform: 'web',
        appVersion: '1.0.0',
        publicKey: extraKey.publicKey,
      })
      .expect(422);

    await request(srv)
      .patch(`/v1/devices/${deviceA.body.deviceId}`)
      .set(bearer(tenantB.token))
      .send({ name: 'Hijack' })
      .expect(404);

    await request(srv)
      .post(`/v1/devices/${deviceA.body.deviceId}/revoke`)
      .set(bearer(tenantB.token))
      .send({ reason: 'Hijack' })
      .expect(404);

    await request(srv)
      .post(`/v1/devices/${deviceA.body.deviceId}/restore`)
      .set(bearer(tenantB.token))
      .send({ reason: 'Hijack' })
      .expect(404);

    await request(srv)
      .post(`/v1/devices/${deviceA.body.deviceId}/replace`)
      .set(bearer(tenantB.token))
      .send({ newDeviceId: deviceB.body.deviceId })
      .expect(404);

    await request(srv)
      .post(`/v1/devices/${deviceB.body.deviceId}/replace`)
      .set(bearer(tenantB.token))
      .send({ newDeviceId: deviceA.body.deviceId })
      .expect(404);
  });
});
