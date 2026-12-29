import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { afterEach, describe, expect, it } from 'vitest';
import { ORG_ID_SETTING, PLATFORM_SETTING, PLATFORM_SETTING_VALUE } from '../src/index.js';

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL('../prisma/migrations/20261229000000_init/migration.sql', import.meta.url)),
  'utf8',
);

const openDbs: PGlite[] = [];

async function openMigratedDb(options: { withAppRole?: boolean } = {}): Promise<PGlite> {
  const db = new PGlite({ extensions: { citext, pg_trgm } });
  openDbs.push(db);
  if (options.withAppRole !== false) {
    await db.exec('CREATE ROLE pos_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;');
  }
  await db.exec(MIGRATION_SQL);
  return db;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) await db.close();
  }
});

/** UUID-shaped deterministic id: hex letter for the tenant, `n` for the row. */
function id(tenant: 'a' | 'b' | 'c', n: number): string {
  const t = tenant.repeat(8);
  return `${t}-${t.slice(0, 4)}-7000-8000-${n.toString(16).padStart(12, '0')}`;
}

const ORG_A = id('a', 0);
const ORG_B = id('b', 0);
const NEW_ID = 'ffffffff-ffff-7fff-8fff-ffffffffffff';

const GLOBAL_TABLES_WITHOUT_RLS = [
  'device_challenges',
  'idempotency_keys',
  'password_reset_tokens',
  'permissions',
  'platform_admins',
  'subscription_features',
  'subscription_plans',
  'user_sessions',
  'users',
];

function seedSql(): string {
  const statements: string[] = [];
  statements.push(
    `INSERT INTO permissions (id, code, description) VALUES ('${id('c', 1)}', 'sale.create', 'Create a sale');`,
    `INSERT INTO subscription_plans (id, code, name, price_amount, currency_code, billing_interval, is_public)
     VALUES ('${id('c', 2)}', 'BASIC', 'Basic', 0, 'MMK', 'MONTHLY', true);`,
  );

  for (const tenant of ['a', 'b'] as const) {
    const t = tenant === 'a' ? ORG_A : ORG_B;
    const org = `'${t}'`;
    const user = `'${id(tenant, 1)}'`;
    const branch = `'${id(tenant, 2)}'`;
    const member = `'${id(tenant, 3)}'`;
    const role = `'${id(tenant, 4)}'`;
    const unit = `'${id(tenant, 5)}'`;
    const product = `'${id(tenant, 6)}'`;
    const variant = `'${id(tenant, 7)}'`;
    const productUnit = `'${id(tenant, 8)}'`;
    const customer = `'${id(tenant, 9)}'`;
    const supplier = `'${id(tenant, 10)}'`;
    const device = `'${id(tenant, 11)}'`;
    const session = `'${id(tenant, 12)}'`;
    const sale = `'${id(tenant, 13)}'`;
    const op = `'${id(tenant, 20)}'`;
    statements.push(
      `INSERT INTO organizations (id, name, status, updated_at) VALUES (${org}, 'Shop ${tenant}', 'ACTIVE', now());`,
      `INSERT INTO users (id, name, status, updated_at) VALUES (${user}, 'Cashier ${tenant}', 'ACTIVE', now());`,
      `INSERT INTO branches (id, organization_id, code, name, is_active, updated_at)
       VALUES (${branch}, ${org}, 'B1', 'Main', true, now());`,
      `INSERT INTO organization_settings (id, organization_id, key, value, updated_at)
       VALUES ('${id(tenant, 30)}', ${org}, 'tax.enabled', 'true'::jsonb, now());`,
      `INSERT INTO roles (id, organization_id, name, is_system, updated_at)
       VALUES (${role}, ${org}, 'OWNER', true, now());`,
      `INSERT INTO role_permissions (organization_id, role_id, permission_id)
       VALUES (${org}, ${role}, '${id('c', 1)}');`,
      `INSERT INTO organization_members (id, organization_id, user_id, display_name, pin_verifier, status, permissions_version, updated_at)
       VALUES (${member}, ${org}, ${user}, 'Cashier', 'argon2id$test', 'ACTIVE', 1, now());`,
      `INSERT INTO units (id, organization_id, code, name_en, allows_fraction, updated_at)
       VALUES (${unit}, ${org}, 'PCS', 'Piece', false, now());`,
      `INSERT INTO products (id, organization_id, name, updated_at) VALUES (${product}, ${org}, 'Tea', now());`,
      `INSERT INTO product_variants (id, organization_id, product_id, name, base_unit_id, is_default, is_active, updated_at)
       VALUES (${variant}, ${org}, ${product}, 'Default', ${unit}, true, true, now());`,
      `INSERT INTO product_units (id, organization_id, variant_id, unit_id, factor, is_base, updated_at)
       VALUES (${productUnit}, ${org}, ${variant}, ${unit}, 1, true, now());`,
      `INSERT INTO customers (id, organization_id, name, updated_at) VALUES (${customer}, ${org}, 'Customer ${tenant}', now());`,
      `INSERT INTO suppliers (id, organization_id, name, updated_at) VALUES (${supplier}, ${org}, 'Supplier ${tenant}', now());`,
      `INSERT INTO devices (id, organization_id, branch_id, installation_id, device_code, name, public_key, platform, app_version, status, registered_by)
       VALUES (${device}, ${org}, ${branch}, '${id(tenant, 14)}', 'D1', 'Front', '{}'::jsonb, 'web', '1.0.0', 'ACTIVE', ${member});`,
      `INSERT INTO device_sync_states (organization_id, device_id, last_device_seq, pulled_seq, storage_usage_bytes, storage_quota_bytes, pending_count, rejected_count, clock_offset_ms, payload_version, bootstrap_status, updated_at)
       VALUES (${org}, ${device}, 0, 0, 0, 0, 0, 0, 0, 1, 'DONE', now());`,
      `INSERT INTO cash_sessions (id, organization_id, branch_id, device_id, created_by, occurred_at, business_date, op_id, status, opening_float, last_seq)
       VALUES (${session}, ${org}, ${branch}, ${device}, ${member}, now(), DATE '2026-12-29', ${op}, 'OPEN', 0, 0);`,
      `INSERT INTO sales (id, organization_id, branch_id, device_id, created_by, occurred_at, business_date, op_id,
          receipt_number, customer_id, cash_session_id, price_type, currency_code, currency_exponent, subtotal,
          line_discount_total, order_discount_total, tax_total, tax_added, rounding_amount, total, paid_total,
          credit_amount, receipt_snapshot, last_seq)
       VALUES (${sale}, ${org}, ${branch}, ${device}, ${member}, now(), DATE '2026-12-29', ${op},
          'R-1', ${customer}, ${session}, 'RETAIL', 'MMK', 0, 1000, 0, 0, 0, 0, 0, 1000, 1000, 0, '{}'::jsonb, 0);`,
      `INSERT INTO sale_items (id, organization_id, sale_id, line_no, variant_id, product_unit_id, product_name,
          variant_name, unit_name, unit_factor, quantity, unit_price, gross_amount, discount_amount,
          order_discount_share, tax_rate_bp, tax_inclusive, tax_amount, net_total)
       VALUES ('${id(tenant, 15)}', ${org}, ${sale}, 1, ${variant}, ${productUnit}, 'Tea', 'Default', 'Piece',
          1, 1, 1000, 1000, 0, 0, 0, false, 0, 1000);`,
      `INSERT INTO sale_payments (id, organization_id, sale_id, method, amount, verification_status)
       VALUES ('${id(tenant, 16)}', ${org}, ${sale}, 'CASH', 1000, 'NOT_REQUIRED');`,
      `INSERT INTO inventory (id, organization_id, branch_id, variant_id, quantity, updated_at)
       VALUES ('${id(tenant, 17)}', ${org}, ${branch}, ${variant}, 1, now());`,
      `INSERT INTO inventory_movements (id, organization_id, branch_id, device_id, created_by, occurred_at, business_date, op_id, variant_id, quantity, type)
       VALUES ('${id(tenant, 18)}', ${org}, ${branch}, ${device}, ${member}, now(), DATE '2026-12-29', ${op}, ${variant}, 1, 'OPENING');`,
      `INSERT INTO purchases (id, organization_id, branch_id, supplier_id, purchase_number, status, total, updated_at)
       VALUES ('${id(tenant, 19)}', ${org}, ${branch}, ${supplier}, 'P-1', 'ORDERED', 0, now());`,
      `INSERT INTO purchase_items (id, organization_id, purchase_id, variant_id, product_unit_id, unit_factor, ordered_quantity, received_quantity, unit_cost, line_total)
       VALUES ('${id(tenant, 21)}', ${org}, '${id(tenant, 19)}', ${variant}, ${productUnit}, 1, 1, 0, 100, 100);`,
      `INSERT INTO expense_categories (id, organization_id, name, is_active, updated_at)
       VALUES ('${id(tenant, 22)}', ${org}, 'Rent', true, now());`,
      `INSERT INTO expenses (id, organization_id, branch_id, device_id, created_by, occurred_at, business_date, op_id, category_id, amount, method)
       VALUES ('${id(tenant, 23)}', ${org}, ${branch}, ${device}, ${member}, now(), DATE '2026-12-29', ${op}, '${id(tenant, 22)}', 100, 'CASH');`,
      `INSERT INTO branch_settings (id, organization_id, branch_id, key, value, updated_at)
       VALUES ('${id(tenant, 24)}', ${org}, ${branch}, 'receipt.footer', '"Thanks"'::jsonb, now());`,
      `INSERT INTO sync_operations (organization_id, op_id, device_id, device_seq, type, payload_version, branch_id, payload, payload_hash, actor_member_id, occurred_at, received_at, status, server_seq, batch_id)
       VALUES (${org}, ${op}, ${device}, 1, 'sale.complete', 1, ${branch}, '{}'::jsonb, decode('00', 'hex'), ${member}, now(), now(), 'APPLIED', 1, '${id(tenant, 25)}');`,
      `INSERT INTO quarantined_operations (id, organization_id, device_id, branch_id, op_id, device_seq, envelope, envelope_hash, received_via, decision)
       VALUES ('${id(tenant, 26)}', ${org}, ${device}, ${branch}, '${id(tenant, 27)}', 2, '{}'::jsonb, decode('00', 'hex'), 'DEVICE', 'PENDING');`,
      `INSERT INTO subscriptions (id, organization_id, plan_id, status, current_period_start, current_period_end, cancel_at_period_end)
       VALUES ('${id(tenant, 28)}', ${org}, '${id('c', 2)}', 'ACTIVE', now(), now() + interval '30 days', false);`,
      `INSERT INTO audit_logs (id, organization_id, actor_type, actor_id, action, entity_type, entity_id, occurred_at, received_at)
       VALUES ('${id(tenant, 29)}', ${org}, 'USER', ${member}, 'test.action', 'customer', ${customer}, now(), now());`,
    );
  }
  statements.push(
    `INSERT INTO audit_logs (id, organization_id, actor_type, actor_id, action, entity_type, entity_id, occurred_at, received_at)
     VALUES ('${id('c', 3)}', NULL, 'PLATFORM', '${id('c', 4)}', 'platform.login', 'platform_admin', '${id('c', 4)}', now(), now());`,
  );
  return statements.join('\n');
}

async function queryError(db: PGlite, sql: string, params: unknown[] = []): Promise<unknown> {
  try {
    await db.query(sql, params);
  } catch (error) {
    return error;
  }
  throw new Error(`Expected query to fail: ${sql}`);
}

async function expectTenantError(
  db: PGlite,
  org: string,
  sql: string,
  pattern: RegExp,
): Promise<void> {
  await db.exec('BEGIN');
  try {
    await db.query("SELECT set_config('app.org_id', $1, true)", [org]);
    const error = await queryError(db, sql);
    expect(String(error)).toMatch(pattern);
  } finally {
    await db.exec('ROLLBACK');
  }
}

async function inTransaction(db: PGlite, fn: () => Promise<void>): Promise<void> {
  await db.exec('BEGIN');
  try {
    await fn();
    await db.exec('COMMIT');
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

describe('cloud baseline migration', () => {
  it('creates every table from DATABASE_SCHEMA §2–§11 on an empty database', async () => {
    const db = await openMigratedDb({ withAppRole: false });

    const tables = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
    );
    expect(tables.rows[0]?.count).toBe(71);

    const counts = await db.query<{ tables: number; checks: number }>(
      `SELECT
         (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public') AS tables,
         (SELECT count(*)::int FROM pg_constraint c
            JOIN pg_class t ON t.oid = c.conrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = 'public' AND c.contype = 'c' AND c.conname <> '') AS checks`,
    );
    // 34 hand-written CHECK constraints (DATABASE_SCHEMA.md §2–§11).
    expect(counts.rows[0]?.checks).toBe(34);

    const extensions = await db.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname IN ('citext','pg_trgm') ORDER BY extname",
    );
    expect(extensions.rows.map((row) => row.extname)).toEqual(['citext', 'pg_trgm']);

    const indexes = await db.query<{ name: string }>(
      `SELECT c.relname AS name
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'i'`,
    );
    const names = new Set(indexes.rows.map((row) => row.name));
    for (const index of [
      'product_images_org_product_sha256_active_key',
      'product_prices_identity_key',
      'subscription_payments_method_transaction_ref_active_key',
      'device_challenges_expires_at_idx',
      'idempotency_keys_expires_at_idx',
      'products_org_category_active_idx',
      'products_name_trgm_idx',
      'products_name_alt_trgm_idx',
      'product_variants_name_trgm_idx',
      'product_categories_name_trgm_idx',
      'product_categories_name_alt_trgm_idx',
    ]) {
      expect(names.has(index), index).toBe(true);
    }
  });

  it('enables RLS with a tenant policy on every tenant table and on organizations/audit_logs only otherwise', async () => {
    const db = await openMigratedDb();

    const rows = await db.query<{ relname: string; relrowsecurity: boolean; policies: number }>(
      `SELECT c.relname, c.relrowsecurity,
              (SELECT count(*)::int FROM pg_policies p
                WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY c.relname`,
    );
    const withoutRls = rows.rows.filter((row) => !row.relrowsecurity).map((row) => row.relname);
    expect(withoutRls).toEqual(GLOBAL_TABLES_WITHOUT_RLS);
    for (const row of rows.rows) {
      expect(row.policies, row.relname).toBe(row.relrowsecurity ? 1 : 0);
    }

    const tenantTables = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'organization_id'
        ORDER BY table_name`,
    );
    const rlsTables = new Set(
      rows.rows.filter((row) => row.relrowsecurity).map((row) => row.relname),
    );
    // Every table carrying organization_id is RLS-protected (audit_logs included here).
    for (const { table_name } of tenantTables.rows) {
      expect(rlsTables.has(table_name), table_name).toBe(true);
    }
    expect(rlsTables.size).toBe(tenantTables.rows.length + 1); // + organizations (tenant root)
    expect(rlsTables.size).toBe(62);

    const policy = await db.query<{ qual: string; with_check: string }>(
      "SELECT qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customers'",
    );
    expect(policy.rows[0]?.qual).toContain(ORG_ID_SETTING);
    expect(policy.rows[0]?.qual).toContain(PLATFORM_SETTING);
    expect(policy.rows[0]?.qual).toContain(`= '${PLATFORM_SETTING_VALUE}'`);
    expect(policy.rows[0]?.with_check).toContain(ORG_ID_SETTING);
    expect(policy.rows[0]?.with_check).toContain(PLATFORM_SETTING);
  });

  it('allows duplicate offline-safe keys, rejects invalid enumerations/amounts and enforces scoped uniqueness', async () => {
    const db = await openMigratedDb();
    await db.exec(seedSql());
    const org = ORG_A;

    // Phone, SKU, unit code and receipt number are flagged, never rejected by a constraint.
    await db.exec(`
      INSERT INTO customers (id, organization_id, name, phone, updated_at) VALUES
        ('${id('a', 101)}', '${org}', 'A', '09123456789', now()),
        ('${id('a', 102)}', '${org}', 'B', '09123456789', now());
      INSERT INTO product_variants (id, organization_id, product_id, name, sku, base_unit_id, is_default, is_active, updated_at) VALUES
        ('${id('a', 103)}', '${org}', '${id('a', 6)}', 'X', 'SKU-1', '${id('a', 5)}', false, true, now()),
        ('${id('a', 104)}', '${org}', '${id('a', 6)}', 'Y', 'SKU-1', '${id('a', 5)}', false, true, now());
      INSERT INTO units (id, organization_id, code, name_en, allows_fraction, updated_at) VALUES
        ('${id('a', 105)}', '${org}', 'BOX', 'Box', false, now()),
        ('${id('a', 106)}', '${org}', 'BOX', 'Box', false, now());
    `);

    // Enum and amount CHECK constraints.
    const badRate = await queryError(
      db,
      `INSERT INTO tax_rates (id, organization_id, name, rate_bp, is_inclusive, is_active, updated_at)
       VALUES ('${id('a', 110)}', '${org}', 'Bad', -1, false, true, now())`,
    );
    expect(String(badRate)).toMatch(/check constraint/i);
    await expect(
      db.query(`UPDATE sales SET return_status = 'BOGUS' WHERE id = '${id('a', 13)}'`),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      db.query(
        `INSERT INTO expenses (id, organization_id, branch_id, device_id, created_by, occurred_at, business_date, op_id, category_id, amount, method)
         VALUES ('${id('a', 111)}', '${org}', '${id('a', 2)}', '${id('a', 11)}', '${id('a', 3)}', now(), DATE '2026-12-29', '${id('a', 20)}', '${id('a', 22)}', 0, 'CASH')`,
      ),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      db.query(
        `INSERT INTO product_units (id, organization_id, variant_id, unit_id, factor, is_base, updated_at)
         VALUES ('${id('a', 112)}', '${org}', '${id('a', 7)}', '${id('a', 105)}', 0, false, now())`,
      ),
    ).rejects.toThrow(/check constraint/i);

    // product_images: unique per active (product, sha256); a soft-deleted row no longer blocks it.
    await db.exec(`
      INSERT INTO product_images (id, organization_id, product_id, object_key, sha256, content_type, size_bytes, width, height, sort_order, updated_at)
      VALUES ('${id('a', 120)}', '${org}', '${id('a', 6)}', 'k1', 'sha-active', 'image/png', 10, 1, 1, 0, now());
    `);
    await expect(
      db.query(
        `INSERT INTO product_images (id, organization_id, product_id, object_key, sha256, content_type, size_bytes, width, height, sort_order, updated_at)
         VALUES ('${id('a', 121)}', '${org}', '${id('a', 6)}', 'k2', 'sha-active', 'image/png', 10, 1, 1, 1, now())`,
      ),
    ).rejects.toThrow(/unique constraint/i);
    await db.exec(`
      UPDATE product_images SET deleted_at = now() WHERE id = '${id('a', 120)}';
      INSERT INTO product_images (id, organization_id, product_id, object_key, sha256, content_type, size_bytes, width, height, sort_order, updated_at)
      VALUES ('${id('a', 122)}', '${org}', '${id('a', 6)}', 'k3', 'sha-active', 'image/png', 10, 1, 1, 0, now());
    `);

    // product_prices: identity is (variant, unit, type, coalesce(branch)), so NULL branch is one key.
    const priceInsert = (row: number, branch: string | null) =>
      `INSERT INTO product_prices (id, organization_id, variant_id, product_unit_id, price_type, branch_id, amount, updated_at)
       VALUES ('${id('a', row)}', '${org}', '${id('a', 7)}', '${id('a', 8)}', 'RETAIL', ${branch}, 1000, now())`;
    await db.exec(priceInsert(130, 'NULL'));
    await expect(db.query(priceInsert(131, 'NULL'))).rejects.toThrow(/unique constraint/i);
    await db.exec(priceInsert(132, `'${id('a', 2)}'`));
    await expect(db.query(priceInsert(133, `'${id('a', 2)}'`))).rejects.toThrow(
      /unique constraint/i,
    );

    // subscription_payments: one non-rejected payment per gateway reference; rejected ones do not block.
    const subPayment = (row: number, status: string) =>
      `INSERT INTO subscription_payments (id, organization_id, subscription_id, method, amount, transaction_ref, proof_object_key, plan_id, months, expected_amount, status)
       VALUES ('${id('a', row)}', '${org}', '${id('a', 28)}', 'KBZPAY', 5000, 'TXN-1', 'proof/k', '${id('c', 2)}', 1, 5000, '${status}')`;
    await db.exec(subPayment(140, 'APPROVED'));
    await db.exec(subPayment(141, 'REJECTED'));
    await expect(db.query(subPayment(142, 'PENDING_REVIEW'))).rejects.toThrow(/unique constraint/i);

    // The first migration already granted pos_app DML on every table despite later statements.
    const grants = await db.query<{ sales: boolean; audit_update: boolean }>(
      `SELECT has_table_privilege('pos_app', 'sales', 'SELECT') AS sales,
              has_table_privilege('pos_app', 'audit_logs', 'UPDATE') AS audit_update`,
    );
    expect(grants.rows[0]).toEqual({ sales: true, audit_update: false });

    // Composite foreign keys make a cross-tenant reference impossible even for a privileged query.
    const crossTenant = await queryError(
      db,
      `INSERT INTO sale_items (id, organization_id, sale_id, line_no, variant_id, product_unit_id, product_name, variant_name,
         unit_name, unit_factor, quantity, unit_price, gross_amount, discount_amount, order_discount_share, tax_rate_bp,
         tax_inclusive, tax_amount, net_total)
       VALUES ('${id('a', 150)}', '${org}', '${id('b', 13)}', 2, '${id('a', 7)}', '${id('a', 8)}', 'X', 'Y', 'Z', 1, 1, 1, 1, 0, 0, 0, false, 0, 1)`,
    );
    expect(crossTenant).toMatchObject({ code: '23503' });
  });

  it('hides other tenants through RLS and lets the platform flag cross tenant boundaries', async () => {
    const db = await openMigratedDb();
    await db.exec(seedSql());

    const privileges = await db.query<{
      update: boolean;
      delete: boolean;
      insert: boolean;
      select: boolean;
      bypass: boolean;
    }>(
      `SELECT has_table_privilege('pos_app', 'audit_logs', 'UPDATE') AS update,
              has_table_privilege('pos_app', 'audit_logs', 'DELETE') AS delete,
              has_table_privilege('pos_app', 'audit_logs', 'INSERT') AS insert,
              has_table_privilege('pos_app', 'audit_logs', 'SELECT') AS select,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'pos_app') AS bypass`,
    );
    expect(privileges.rows[0]).toEqual({
      update: false,
      delete: false,
      insert: true,
      select: true,
      bypass: false,
    });

    await db.exec('SET ROLE pos_app');

    // Fail closed: with no tenant and no platform flag nothing is visible, and writes are refused.
    const empty = await db.query<{ c: number; o: number; a: number }>(
      `SELECT (SELECT count(*)::int FROM customers) AS c,
              (SELECT count(*)::int FROM organizations) AS o,
              (SELECT count(*)::int FROM audit_logs) AS a`,
    );
    expect(empty.rows[0]).toEqual({ c: 0, o: 0, a: 0 });
    await expect(
      db.query(
        `INSERT INTO customers (id, organization_id, name, updated_at)
         VALUES ('${NEW_ID}', '${ORG_A}', 'Ghost', now())`,
      ),
    ).rejects.toThrow(/row-level security/i);

    const seededTables = [
      'organizations',
      'branches',
      'organization_settings',
      'roles',
      'role_permissions',
      'organization_members',
      'units',
      'products',
      'product_variants',
      'product_units',
      'customers',
      'suppliers',
      'devices',
      'device_sync_states',
      'cash_sessions',
      'sales',
      'sale_items',
      'sale_payments',
      'inventory',
      'inventory_movements',
      'purchases',
      'purchase_items',
      'expense_categories',
      'expenses',
      'branch_settings',
      'sync_operations',
      'quarantined_operations',
      'subscriptions',
      'audit_logs',
    ];

    for (const [tenant, org] of [
      ['a', ORG_A],
      ['b', ORG_B],
    ] as const) {
      const otherTenant = tenant === 'a' ? 'b' : 'a';
      const otherOrg = tenant === 'a' ? ORG_B : ORG_A;
      await inTransaction(db, async () => {
        await db.query("SELECT set_config('app.org_id', $1, true)", [org]);
        for (const table of seededTables) {
          const column = table === 'organizations' ? 'id' : 'organization_id';
          const own = await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM ${table}`);
          const foreign = await db.query<{ c: number }>(
            `SELECT count(*)::int AS c FROM ${table} WHERE ${column} = $1`,
            [otherOrg],
          );
          expect(own.rows[0]?.c, `${tenant}:${table}`).toBe(1);
          expect(foreign.rows[0]?.c, `${tenant}:${table}:foreign`).toBe(0);
        }

        // Reading a row by its known id returns nothing; updating it touches nothing.
        const customerOther = await db.query(
          `SELECT id FROM customers WHERE id = '${id(otherTenant, 9)}'`,
        );
        expect(customerOther.rows).toHaveLength(0);
        const update = await db.query(
          `UPDATE customers SET name = 'Hacked' WHERE id = '${id(otherTenant, 9)}' RETURNING id`,
        );
        expect(update.rows).toHaveLength(0);
        const del = await db.query(
          `DELETE FROM customers WHERE id = '${id(otherTenant, 9)}' RETURNING id`,
        );
        expect(del.rows).toHaveLength(0);

        // Own-tenant write succeeds.
        await db.query(
          `INSERT INTO customers (id, organization_id, name, updated_at)
           VALUES ($1, $2, 'Own', now())`,
          [id(tenant, 200), org],
        );

        // Platform audit rows (organization_id NULL) are not visible to a tenant.
        const platformRows = await db.query(
          `SELECT id FROM audit_logs WHERE organization_id IS NULL`,
        );
        expect(platformRows.rows).toHaveLength(0);
      });

      // Writing a row that claims the other tenant is refused by WITH CHECK.
      await expectTenantError(
        db,
        org,
        `INSERT INTO customers (id, organization_id, name, updated_at)
         VALUES ('${NEW_ID}', '${otherOrg}', 'Forged', now())`,
        /row-level security/i,
      );
      // Audit logs are append-only for the app role, even inside its own tenant.
      await expectTenantError(
        db,
        org,
        `UPDATE audit_logs SET action = 'tampered' WHERE id = '${id(tenant, 29)}'`,
        /permission denied/i,
      );
    }

    // Platform operator transaction: sees both tenants and the platform audit row, can write new tenants.
    await inTransaction(db, async () => {
      await db.query("SELECT set_config('app.platform', 'on', true)");
      const counts = await db.query<{ c: number; o: number; a: number }>(
        `SELECT (SELECT count(*)::int FROM customers) AS c,
                (SELECT count(*)::int FROM organizations) AS o,
                (SELECT count(*)::int FROM audit_logs) AS a`,
      );
      expect(counts.rows[0]).toEqual({ c: 4, o: 2, a: 3 });
      await db.query(
        `INSERT INTO audit_logs (id, organization_id, actor_type, actor_id, action, entity_type, entity_id, occurred_at, received_at)
         VALUES ('${NEW_ID}', NULL, 'PLATFORM', '${id('c', 4)}', 'platform.test', 'platform_admin', '${id('c', 4)}', now(), now())`,
      );
      await db.query(
        `INSERT INTO organizations (id, name, status, updated_at) VALUES ('${id('c', 0)}', 'New org', 'ACTIVE', now())`,
      );
    });

    await db.exec('RESET ROLE');
    const platformAudit = await db.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM audit_logs WHERE organization_id IS NULL',
    );
    expect(platformAudit.rows[0]?.c).toBe(2);
    const forged = await db.query<{ c: number }>(
      "SELECT count(*)::int AS c FROM customers WHERE name = 'Forged'",
    );
    expect(forged.rows[0]?.c).toBe(0);
  });
});
