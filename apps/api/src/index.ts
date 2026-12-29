/**
 * API entry module (Phase 1: cloud database baseline only).
 *
 * The NestJS application modules arrive in Phase 2. The constants below are the
 * PostgreSQL session settings used by the Row Level Security policies created
 * in `prisma/migrations/20261229000000_init/migration.sql`. They are set with
 * `set_config(name, value, true)` inside each transaction and never on a pooled
 * connection (DATABASE_SCHEMA.md §12; ADR-54).
 */

/** Tenant from the authenticated token, never from a request body. */
export const ORG_ID_SETTING = 'app.org_id';

/** Set to `PLATFORM_SETTING_VALUE` only by platform-operator routes. */
export const PLATFORM_SETTING = 'app.platform';

/** The value of `app.platform` that permits cross-tenant platform queries. */
export const PLATFORM_SETTING_VALUE = 'on';
