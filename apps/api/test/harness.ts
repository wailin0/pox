import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { AppConfigToken } from '../src/config.provider.js';
import type { AppConfig } from '../src/config.js';

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL('../prisma/migrations/20261229000000_init/migration.sql', import.meta.url)),
  'utf8',
);

export interface TestContext {
  readonly app: NestExpressApplication;
  readonly db: PGlite;
  close(): Promise<void>;
}

/**
 * Boots the real Nest application against PGlite exposed as a PostgreSQL
 * socket and runs every tenant/platform transaction as the non-owner `pos_app`
 * role, so Row Level Security is exercised exactly as in production.
 */
export async function createTestContext(): Promise<TestContext> {
  const db = new PGlite({ extensions: { citext, pg_trgm } });
  await db.exec('CREATE ROLE pos_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;');
  await db.exec(MIGRATION_SQL);
  const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 1 });
  await server.start();
  const connectionString = `postgresql://postgres@${server.getServerConn()}/postgres`;
  const config: AppConfig = {
    nodeEnv: 'test',
    port: 0,
    databaseUrl: connectionString,
    dbRlsRole: 'pos_app',
    jwtPrivateJwk: undefined,
    jwtPublicJwk: undefined,
    jwtKid: 'test-1',
    accessTokenTtl: '15m',
    deviceTokenTtl: '15m',
    refreshTokenTtlDays: 30,
    webOrigins: [],
    exposeDevTokens: true,
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AppConfigToken)
    .useValue(config)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  await app.init();
  return {
    app,
    db,
    close: async () => {
      await app.close();
      await server.stop();
      await db.close();
    },
  };
}

export type Agent = ReturnType<typeof request>;

export interface RegisteredTenant {
  readonly token: string;
  readonly refresh: string;
  readonly csrf: string;
  readonly user: { id: string; email: string; name: string };
  readonly organization: { id: string; name: string; version: number };
  readonly branch: { id: string; name: string; code: string; version: number };
  readonly memberId: string;
}

function cookiesOf(response: request.Response): { refresh: string; csrf: string } {
  const header = response.headers['set-cookie'];
  const list = Array.isArray(header) ? header : header ? [header] : [];
  let refresh = '';
  let csrf = '';
  for (const cookie of list) {
    const [pair] = cookie.split(';');
    if (!pair) continue;
    if (pair.startsWith('pos_refresh=')) refresh = pair.slice('pos_refresh='.length);
    if (pair.startsWith('pos_csrf=')) csrf = pair.slice('pos_csrf='.length);
  }
  return { refresh, csrf };
}

export function decodeJwt(token: string): Record<string, unknown> {
  const [, payload] = token.split('.');
  if (!payload) throw new Error('Not a JWT');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
}

let counter = 0;

export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}.${counter}.${Date.now()}@example.com`;
}

export async function registerTenant(
  app: NestExpressApplication,
  overrides: Partial<{
    email: string;
    name: string;
    password: string;
    organizationName: string;
    branchName: string;
    branchCode: string;
    pin: string;
    headers: Record<string, string>;
  }> = {},
): Promise<RegisteredTenant> {
  const email = overrides.email ?? uniqueEmail('owner');
  const body = {
    name: overrides.name ?? 'Owner Name',
    email,
    password: overrides.password ?? 'correct horse battery',
    organizationName: overrides.organizationName ?? 'Test Shop',
    branchName: overrides.branchName ?? 'Main Branch',
    branchCode: overrides.branchCode ?? 'MAIN',
    pin: overrides.pin ?? '482916',
  };
  const response = await request(app.getHttpServer())
    .post('/v1/auth/register')
    .set(overrides.headers ?? {})
    .send(body)
    .expect(201);
  const { refresh, csrf } = cookiesOf(response);
  const token = response.body.accessToken as string;
  const payload = decodeJwt(token);
  return {
    token,
    refresh,
    csrf,
    user: response.body.user,
    organization: response.body.organization,
    branch: response.body.branch,
    memberId: payload.member as string,
  };
}

export function cookieHeader(refresh: string, csrf: string): string {
  return `pos_refresh=${refresh}; pos_csrf=${csrf}`;
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export function setCookies(response: request.Response): { refresh: string; csrf: string } {
  return cookiesOf(response);
}

/** Creates an ECDSA P-256 device key pair and a base64url raw r‖s signer. */
export async function createDeviceKey(): Promise<{
  publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  sign(message: string): Promise<string>;
}> {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const exported = await crypto.subtle.exportKey('jwk', publicKey);
  const key = {
    kty: 'EC' as const,
    crv: 'P-256' as const,
    x: exported.x ?? '',
    y: exported.y ?? '',
  };
  return {
    publicKey: key,
    sign: async (message: string) => {
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        new TextEncoder().encode(message),
      );
      return Buffer.from(signature).toString('base64url');
    },
  };
}
