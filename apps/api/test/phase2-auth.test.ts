import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  bearer,
  cookieHeader,
  createTestContext,
  decodeJwt,
  registerTenant,
  setCookies,
  uniqueEmail,
  type TestContext,
} from './harness.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
}, 120_000);

afterAll(async () => {
  await ctx.close();
});

describe('health', () => {
  it('answers GET /v1/health/ping with 204 and Date', async () => {
    const res = await request(ctx.app.getHttpServer()).get('/v1/health/ping');
    expect(res.status).toBe(204);
    expect(res.headers.date).toBeDefined();
    expect(res.headers['x-request-id']).toMatch(/^req_/);
  });
});

describe('scenario A: registration', () => {
  it('creates user, organization, owner, branch, roles, trial and sync head in one transaction', async () => {
    const email = uniqueEmail('scenario-a');
    const res = await request(ctx.app.getHttpServer()).post('/v1/auth/register').send({
      name: 'Aung Owner',
      email: email.toUpperCase(),
      password: 'a-strong-password',
      organizationName: 'Aung Mart',
      branchName: 'Main',
      branchCode: 'MAIN',
      pin: '482916',
    });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
    expect(res.body.organization.name).toBe('Aung Mart');
    expect(res.body.organization.currencyCode).toBe('MMK');
    expect(res.body.branch.code).toBe('MAIN');
    expect(res.body.organizationId).toBeUndefined();
    expect(res.body.accessToken).toEqual(expect.any(String));
    const claims = decodeJwt(res.body.accessToken);
    expect(claims.aud).toBe('pos-user');
    expect(claims.org).toBe(res.body.organization.id);
    expect(claims.sub).toBe(res.body.user.id);

    const cookies = res.headers['set-cookie'] as unknown as string[];
    const refreshCookie = cookies.find((c) => c.startsWith('pos_refresh='));
    const csrfCookie = cookies.find((c) => c.startsWith('pos_csrf='));
    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('SameSite=Strict');
    expect(refreshCookie).toContain('Path=/v1/auth');
    expect(csrfCookie).not.toContain('HttpOnly');

    const orgId = res.body.organization.id as string;
    const memberId = claims.member as string;
    const db = ctx.db;

    const org = await db.query<{ id: string; name: string }>(
      'SELECT id, name FROM organizations WHERE id = $1',
      [orgId],
    );
    expect(org.rows).toHaveLength(1);
    // One initial sequence for the whole bootstrap, many change_log rows.
    const head = await db.query<{ last_seq: string }>(
      'SELECT last_seq::text AS last_seq FROM organization_sync_heads WHERE organization_id = $1',
      [orgId],
    );
    expect(head.rows[0]?.last_seq).toBe('1');
    const changes = await db.query<{ entity_type: string; n: number }>(
      `SELECT entity_type, COUNT(*)::int AS n FROM change_log
       WHERE organization_id = $1 AND seq = 1 GROUP BY entity_type ORDER BY entity_type`,
      [orgId],
    );
    const counts = Object.fromEntries(changes.rows.map((r) => [r.entity_type, r.n]));
    expect(counts).toEqual({
      branch: 1,
      member: 1,
      organization: 1,
      role: 4,
      setting: 4,
    });

    const roles = await db.query<{ name: string; is_system: boolean; perms: number }>(
      `SELECT r.name, r.is_system, COUNT(rp.permission_id)::int AS perms
       FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
       WHERE r.organization_id = $1 GROUP BY r.id ORDER BY r.name`,
      [orgId],
    );
    expect(roles.rows.map((r) => r.name)).toEqual(['CASHIER', 'MANAGER', 'OWNER', 'STOCK_CLERK']);
    expect(roles.rows.every((r) => r.is_system)).toBe(true);
    const totalPermissions = await db.query<{ n: number }>(
      'SELECT COUNT(*)::int AS n FROM permissions',
    );
    expect(totalPermissions.rows[0]?.n).toBe(32);
    expect(roles.rows.find((r) => r.name === 'OWNER')?.perms).toBe(32);

    const owner = await db.query<{
      status: string;
      pin_verifier: string;
      user_id: string;
      display_name: string;
    }>(
      'SELECT status, pin_verifier, user_id, display_name FROM organization_members WHERE id = $1 AND organization_id = $2',
      [memberId, orgId],
    );
    expect(owner.rows[0]?.status).toBe('ACTIVE');
    expect(owner.rows[0]?.pin_verifier).toMatch(/^\$argon2id\$/);
    expect(owner.rows[0]?.pin_verifier).not.toContain('482916');
    // The PIN verifier must never be returned by the API.
    expect(JSON.stringify(res.body)).not.toContain('pinVerifier');
    expect(JSON.stringify(res.body)).not.toContain('argon2');

    const user = await db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [res.body.user.id],
    );
    expect(user.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);

    const sub = await db.query<{ status: string; code: string }>(
      `SELECT s.status, p.code FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
       WHERE s.organization_id = $1`,
      [orgId],
    );
    expect(sub.rows[0]).toEqual({ status: 'TRIALING', code: 'PRO' });

    const units = await db.query<{ start: Date }>(
      `SELECT current_period_start AS start FROM subscriptions WHERE organization_id = $1`,
      [orgId],
    );
    expect(units.rows).toHaveLength(1);

    const audit = await db.query<{ action: string }>(
      'SELECT action FROM audit_logs WHERE organization_id = $1 AND action = $2',
      [orgId, 'auth.register'],
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('seeds the five subscription plans with limits', async () => {
    const rows = await ctx.db.query<{ code: string; devices: string | null; staff: string | null }>(
      `SELECT p.code,
              (SELECT value::text FROM subscription_features f WHERE f.plan_id = p.id AND f.key = 'devices.max') AS devices,
              (SELECT value::text FROM subscription_features f WHERE f.plan_id = p.id AND f.key = 'staff.max') AS staff
       FROM subscription_plans p ORDER BY p.code`,
    );
    expect(rows.rows.map((r) => r.code)).toEqual(['BUSINESS', 'ENTERPRISE', 'FREE', 'PRO', 'SOLO']);
    const free = rows.rows.find((r) => r.code === 'FREE');
    expect(JSON.parse(free?.devices ?? '')).toBe(1);
    expect(JSON.parse(free?.staff ?? '')).toBe(1);
    const pro = rows.rows.find((r) => r.code === 'PRO');
    expect(JSON.parse(pro?.devices ?? '')).toBe(3);
    expect(JSON.parse(pro?.staff ?? '')).toBe(3);
  });

  it('validates input and rejects duplicates', async () => {
    const server = ctx.app.getHttpServer();
    const bad = await request(server).post('/v1/auth/register').send({
      name: 'X',
      email: 'not-an-email',
      password: 'short',
      organizationName: 'Shop',
      branchName: 'Main',
      branchCode: 'main',
      pin: '111111',
    });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    expect(bad.body.type).toBe('about:blank');
    expect(bad.body.requestId).toMatch(/^req_/);
    expect(bad.body.errors.length).toBeGreaterThanOrEqual(4);

    const email = uniqueEmail('dupe');
    const tenant = await registerTenant(ctx.app, { email });
    expect(tenant.token).toBeTruthy();
    const dupe = await request(server).post('/v1/auth/register').send({
      name: 'Other',
      email: email,
      password: 'another-password',
      organizationName: 'Other Shop',
      branchName: 'Main',
      branchCode: 'MAIN',
      pin: '194827',
    });
    expect(dupe.status).toBe(409);
    expect(dupe.body.code).toBe('ACCOUNT_EXISTS');
  });

  it('honours Idempotency-Key on registration', async () => {
    const server = ctx.app.getHttpServer();
    const body = {
      name: 'Idem Owner',
      email: uniqueEmail('idem'),
      password: 'a-strong-password',
      organizationName: 'Idem Mart',
      branchName: 'Main',
      branchCode: 'MAIN',
      pin: '482916',
    };
    const key = `idem-${Date.now()}`;
    const first = await request(server)
      .post('/v1/auth/register')
      .set('Idempotency-Key', key)
      .send(body);
    expect(first.status).toBe(201);
    const replay = await request(server)
      .post('/v1/auth/register')
      .set('Idempotency-Key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body.organization.id).toBe(first.body.organization.id);
    expect(replay.body.accessToken).toBe(first.body.accessToken);
    const orgs = await ctx.db.query('SELECT id FROM organizations WHERE name = $1', ['Idem Mart']);
    expect(orgs.rows).toHaveLength(1);
    const conflict = await request(server)
      .post('/v1/auth/register')
      .set('Idempotency-Key', key)
      .send({ ...body, name: 'Changed Name' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('login, refresh, logout', () => {
  it('logs in, rotates refresh tokens, detects reuse and revokes the family', async () => {
    const server = ctx.app.getHttpServer();
    const email = uniqueEmail('login');
    const tenant = await registerTenant(ctx.app, { email });
    const login = await request(server)
      .post('/v1/auth/login')
      .send({ identifier: email.toUpperCase(), password: 'correct horse battery' })
      .expect(200);
    expect(login.body.accessToken).toEqual(expect.any(String));
    expect(login.body.user.id).toBe(tenant.user.id);
    expect(login.body.memberships).toEqual([
      {
        organizationId: tenant.organization.id,
        organizationName: 'Test Shop',
        memberId: tenant.memberId,
        status: 'ACTIVE',
      },
    ]);
    const first = setCookies(login);
    expect(first.refresh).not.toBe('');

    // Wrong password: uniform 401.
    const wrong = await request(server)
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'wrong password!' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');

    // Refresh requires the CSRF header and matching cookie.
    const noCsrf = await request(server)
      .post('/v1/auth/refresh')
      .set('Cookie', cookieHeader(first.refresh, first.csrf));
    expect(noCsrf.status).toBe(403);

    const refreshed = await request(server)
      .post('/v1/auth/refresh')
      .set('Cookie', cookieHeader(first.refresh, first.csrf))
      .set('X-CSRF-Token', first.csrf)
      .expect(200);
    expect(refreshed.body.accessToken).toEqual(expect.any(String));
    const second = setCookies(refreshed);
    expect(second.refresh).not.toBe(first.refresh);
    expect(second.csrf).not.toBe(first.csrf);

    // Reusing the rotated token revokes the whole family.
    const reused = await request(server)
      .post('/v1/auth/refresh')
      .set('Cookie', cookieHeader(first.refresh, first.csrf))
      .set('X-CSRF-Token', first.csrf);
    expect(reused.status).toBe(401);
    expect(reused.body.code).toBe('REFRESH_REUSED');

    const familyDead = await request(server)
      .post('/v1/auth/refresh')
      .set('Cookie', cookieHeader(second.refresh, second.csrf))
      .set('X-CSRF-Token', second.csrf);
    expect(familyDead.status).toBe(401);
    expect(familyDead.body.code).toBe('UNAUTHENTICATED');
  });

  it('locks an account after five failed logins', async () => {
    const server = ctx.app.getHttpServer();
    const email = uniqueEmail('lockout');
    await registerTenant(ctx.app, { email });
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await request(server)
        .post('/v1/auth/login')
        .send({ identifier: email, password: 'not the password' });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    }
    const fifth = await request(server)
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'not the password' });
    expect(fifth.status).toBe(423);
    expect(fifth.body.code).toBe('LOCKED');
    const locked = await request(server)
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'correct horse battery' });
    expect(locked.status).toBe(423);
    const row = await ctx.db.query<{ failed_login_count: number; locked_until: Date | null }>(
      'SELECT failed_login_count, locked_until FROM users WHERE email = $1',
      [email],
    );
    expect(row.rows[0]?.failed_login_count).toBe(5);
    expect(row.rows[0]?.locked_until).not.toBeNull();
  });

  it('logs out idempotently and revokes the refresh token', async () => {
    const server = ctx.app.getHttpServer();
    const tenant = await registerTenant(ctx.app);
    await request(server)
      .post('/v1/auth/logout')
      .set(bearer(tenant.token))
      .set('Cookie', cookieHeader(tenant.refresh, tenant.csrf))
      .expect(204);
    await request(server).post('/v1/auth/logout').set(bearer(tenant.token)).expect(204);
    const refreshed = await request(server)
      .post('/v1/auth/refresh')
      .set('Cookie', cookieHeader(tenant.refresh, tenant.csrf))
      .set('X-CSRF-Token', tenant.csrf);
    expect(refreshed.status).toBe(401);
    const noToken = await request(server).post('/v1/auth/logout');
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe('UNAUTHENTICATED');
  });
});

describe('password reset', () => {
  it('answers uniformly, resets the password, revokes sessions and is single use', async () => {
    const server = ctx.app.getHttpServer();
    const email = uniqueEmail('reset');
    const tenant = await registerTenant(ctx.app, { email });

    const unknown = await request(server)
      .post('/v1/auth/password/forgot')
      .send({ identifier: uniqueEmail('nobody') });
    expect(unknown.status).toBe(202);
    expect(unknown.body.devResetToken).toBeUndefined();

    const forgot = await request(server)
      .post('/v1/auth/password/forgot')
      .send({ identifier: email });
    expect(forgot.status).toBe(202);
    const token = forgot.body.devResetToken as string;
    expect(token.length).toBeGreaterThan(20);

    const stored = await ctx.db.query<{ token_hash: string }>(
      'SELECT token_hash FROM password_reset_tokens ORDER BY expires_at DESC LIMIT 1',
    );
    expect(stored.rows[0]?.token_hash).not.toBe(token);

    const badToken = await request(server)
      .post('/v1/auth/password/reset')
      .send({ token: 'not-a-real-token-value-000000', password: 'new strong password' });
    expect(badToken.status).toBe(410);
    expect(badToken.body.code).toBe('TOKEN_EXPIRED');

    await request(server)
      .post('/v1/auth/password/reset')
      .send({ token, password: 'new strong password' })
      .expect(204);

    // Existing sessions are revoked.
    const refreshed = await request(server)
      .post('/v1/auth/refresh')
      .set('Cookie', cookieHeader(tenant.refresh, tenant.csrf))
      .set('X-CSRF-Token', tenant.csrf);
    expect(refreshed.status).toBe(401);

    await request(server)
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'correct horse battery' })
      .expect(401);
    await request(server)
      .post('/v1/auth/login')
      .send({ identifier: email, password: 'new strong password' })
      .expect(200);

    const reused = await request(server)
      .post('/v1/auth/password/reset')
      .send({ token, password: 'another strong password' });
    expect(reused.status).toBe(410);
    expect(reused.body.code).toBe('TOKEN_EXPIRED');
  });
});

describe('invitations', () => {
  it('invites, accepts, enforces expiry and staff.max', async () => {
    const server = ctx.app.getHttpServer();
    const owner = await registerTenant(ctx.app);

    const roles = await request(server).get('/v1/roles').set(bearer(owner.token)).expect(200);
    const cashier = (roles.body.items as Array<{ id: string; name: string }>).find(
      (r) => r.name === 'CASHIER',
    );
    expect(cashier).toBeDefined();

    const inviteEmail = uniqueEmail('invitee');
    const invited = await request(server)
      .post('/v1/staff/invitations')
      .set(bearer(owner.token))
      .send({ emailOrPhone: inviteEmail, roleId: cashier?.id, branchId: owner.branch.id })
      .expect(201);
    expect(invited.body.token).toEqual(expect.any(String));

    // Inviting an existing member is refused.
    const existing = await request(server)
      .post('/v1/staff/invitations')
      .set(bearer(owner.token))
      .send({ emailOrPhone: owner.user.email, roleId: cashier?.id });
    expect(existing.status).toBe(409);
    expect(existing.body.code).toBe('ALREADY_MEMBER');

    const accepted = await request(server)
      .post('/v1/auth/invitations/accept')
      .send({
        token: invited.body.token,
        name: 'Cashier One',
        password: 'cashier password 1',
        pin: '739251',
      })
      .expect(201);
    expect(accepted.body.user.email).toBe(inviteEmail);
    expect(accepted.body.organization.id).toBe(owner.organization.id);
    const claims = decodeJwt(accepted.body.accessToken as string);
    expect(claims.org).toBe(owner.organization.id);

    const org = await request(server)
      .get('/v1/organizations/current')
      .set(bearer(accepted.body.accessToken as string))
      .expect(200);
    expect(org.body.id).toBe(owner.organization.id);

    const twice = await request(server).post('/v1/auth/invitations/accept').send({
      token: invited.body.token,
      name: 'Again',
      password: 'cashier password 1',
      pin: '739251',
    });
    expect(twice.status).toBe(410);
    expect(twice.body.code).toBe('INVITATION_EXPIRED');

    // Expired invitation.
    const second = await request(server)
      .post('/v1/staff/invitations')
      .set(bearer(owner.token))
      .send({ emailOrPhone: uniqueEmail('expired'), roleId: cashier?.id })
      .expect(201);
    await ctx.db.query(
      `UPDATE staff_invitations SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [second.body.id],
    );
    const expired = await request(server).post('/v1/auth/invitations/accept').send({
      token: second.body.token,
      name: 'Late',
      password: 'cashier password 1',
      pin: '739251',
    });
    expect(expired.status).toBe(410);
    expect(expired.body.code).toBe('INVITATION_EXPIRED');

    // PRO trial allows 3 staff: owner + cashier = 2. A third is fine, a fourth is not.
    await request(server)
      .post('/v1/staff')
      .set(bearer(owner.token))
      .send({ displayName: 'Third', roleId: cashier?.id, pin: '550128' })
      .expect(201);
    const over = await request(server)
      .post('/v1/staff/invitations')
      .set(bearer(owner.token))
      .send({ emailOrPhone: uniqueEmail('over'), roleId: cashier?.id });
    expect(over.status).toBe(402);
    expect(over.body.code).toBe('LIMIT_REACHED');
  });
});
