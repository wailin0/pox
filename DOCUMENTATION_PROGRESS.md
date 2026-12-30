# Documentation Progress

Last updated: 2026-12-29

## Repository assessment
The documentation handoff had no code and no Git repository. On 2026-12-29 a local repository was initialised on `main` (no remote yet) and roadmap Phase 1 foundations were added alongside the documents. See PROJECT_PLAN.md §1.

## Architecture baseline
PROJECT_PLAN.md §3 and §4 (core invariants).

## Checklist

22 required documents, plus 2 handoff files (MASTER_CONTEXT.md and this one).

| # | File | Stage | Status |
|---|---|---|---|
| 1 | PROJECT_PLAN.md | 0 | Written |
| 2 | CLAUDE.md | 7 | Written |
| 3 | docs/PRODUCT_REQUIREMENTS.md | 1 | Written |
| 4 | docs/SYSTEM_ARCHITECTURE.md | 1 | Written |
| 5 | docs/DATABASE_SCHEMA.md | 2 | Written |
| 6 | docs/DATABASE_RELATIONSHIPS.md | 2 | Written |
| 7 | docs/API_SPECIFICATION.md | 4 | Written |
| 8 | docs/OFFLINE_ARCHITECTURE.md | 3 | Written |
| 9 | docs/SYNC_ENGINE.md | 3 | Written |
| 10 | docs/CONFLICT_RESOLUTION.md | 3 | Written |
| 11 | docs/DEVICE_MANAGEMENT.md | 4 | Written |
| 12 | docs/SUBSCRIPTION_AND_PRICING.md | 4 | Written |
| 13 | docs/UI_UX_DESIGN_GUIDELINES.md | 5 | Written |
| 14 | docs/DESIGN_SYSTEM.md | 5 | Written |
| 15 | docs/RESPONSIVE_DESIGN.md | 5 | Written |
| 16 | docs/I18N_GUIDELINES.md | 5 | Written |
| 17 | docs/SECURITY.md | 4 | Written |
| 18 | docs/TESTING_STRATEGY.md | 6 | Written |
| 19 | docs/OFFLINE_FEATURE_MATRIX.md | 3 | Written |
| 20 | docs/DEPLOYMENT.md | 6 | Written |
| 21 | docs/IMPLEMENTATION_ROADMAP.md | 7 | Written |
| 22 | docs/DECISION_LOG.md | 7 | Written |

## Final audit (2026-12-29)

- TESTING_STRATEGY.md and DEPLOYMENT.md were listed as pending but were already written. They were kept unchanged.
- Database, API, offline, sync and conflict documents were compared. Corrections are recorded as ADR-30 to ADR-36 in docs/DECISION_LOG.md.
- Small edits to existing files: DATABASE_SCHEMA, API_SPECIFICATION, OFFLINE_ARCHITECTURE, SYNC_ENGINE, PRODUCT_REQUIREMENTS, SECURITY (ADR-30 to 36), and one file path in PROJECT_PLAN §6. The API push example also gained `currencyExponent` and `taxInclusive`.
- The original master prompt was not available, so coverage against it is unverified.

## Completion review (2026-12-29)

- All 24 files were read. ADR-31 accepted; ADR-30 and 32–36 superseded by ADR-37 to 42 after gaps were found.
- Added ADR-37 to 51, resolutions for Q1–Q14, payload catalogue, DTO mapping, permission checks, quarantine protocol, supplementary offline writes, scenarios AO–AZ and a readiness assessment.
- Edits are additions and targeted corrections; no document was regenerated.

- Made the set model-neutral: agent rules moved to AGENTS.md; CLAUDE.md and GEMINI.md point to it.

## Implementation progress (2026-12-29)

Started roadmap Phase 1 (foundations). Documentation edits were kept in place; nothing was regenerated.

- **Workspace:** pnpm + Turborepo, strict TypeScript (ESM, NodeNext), ESLint flat config with pure-domain/import bans and banned-syntax/raw-colour selectors, Prettier, `.env.example`, `docker-compose.yml`, `scripts/dev-db-init.sql`, GitHub Actions CI.
- **`packages/domain`:** integer money with half-up BigInt helpers, largest-remainder allocation, cash rounding, quantity conversion (`qtyMilli`/cost `E4`), tax, sale calculation, payments, cumulative return refunds, permission catalogue and discount/credit checks. 64 tests including fast-check properties pass.
- **`packages/validation`:** Zod primitives and enums, record DTOs, closed settings catalogue, all 39 MVP operation payload schemas and envelope/push-batch limits. 18 tests pass.
- **`packages/local-db`:** frozen Dexie `version(1)` with 51 tables matching DATABASE_SCHEMA §14, UUIDv7, append-only migration registry, `runLocalTransaction`/`appendOperation` requiring `syncOperations` + `meta` and allocating `deviceSeq`. 20 tests pass (including upgrade with 50 pending operations, failing-upgrade rollback and retry).
- **`apps/api` (database baseline only):** `prisma/schema.prisma` with 71 models from DATABASE_SCHEMA §2–§11; `prisma/migrations/20261229000000_init/migration.sql` generated DDL plus 34 hand-written CHECK constraints, partial/expression/trigram/cleanup indexes, composite/RESTRICT foreign keys, RLS policies and conditional `pos_app` grants. PGlite tests cover empty-database migration, RLS metadata on all 62 protected tables, CHECK/uniqueness behaviour, cross-tenant FK rejection, cross-tenant reads/writes returning nothing/failing, and platform-mode access. 4 tests pass. No NestJS modules yet.
- **Docs clarified (ADR-52, 53, 54):** OFFLINE_ARCHITECTURE §3.1 arithmetic; API_SPECIFICATION §1.2 quantity/cost field mapping; DATABASE_SCHEMA §12 RLS expression/platform setting and §15 scope; DECISION_LOG §6.3; DEPLOYMENT §6 runtime role/grants; AGENTS.md current state and commands; MASTER_CONTEXT §5, §7, §8, §9.
- **Verification:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` pass locally (Node 24.9.0, pnpm 10.34.10). `prisma validate` passes.

## Implementation progress (2026-12-30)

Phase 2 (identity, organization and devices) API implementation, work in progress. Docs were edited in place, nothing regenerated.

- **Stack added to `apps/api`:** NestJS 11 (`@nestjs/common`, `core`, `platform-express`, `testing`), `@prisma/adapter-pg` + `pg`, `jose` (ES256), `@node-rs/argon2`, `cookie-parser`, `zod`, `supertest`, PGlite socket. Prisma 6.19.3 over PGlite's socket server lets integration tests run the real client and RLS as `pos_app`.
- **API modules (`apps/api/src`):** `bootstrap.ts`/`main.ts` (prefix `/v1`, request id, RFC 9457 filter, JSON body limit), `PrismaService` (`tenant()` sets `app.org_id`, `platform()` sets `app.platform`, both transaction-local and under `SET LOCAL ROLE pos_app` in tests), `ChangeRecorder` (org head lock, one seq per transaction, `change_log` rows), `AuditService`, `EntitlementsService` (plans seeded from SUBSCRIPTION §2, 14-day PRO trial, `devices.max`/`staff.max`/`branches.max` enforcement online only), `SeedService` (32 permissions, 5 plans + features), `AuthService`/`AuthController` (register with Idempotency-Key, login with lockout, refresh rotation with reuse detection, logout, forgot/reset, invitation accept, device challenge/token, platform login with TOTP), `OrganizationsService`, `BranchesService`, `StaffService`, `RolesService`, `SettingsService`, `TaxRatesService`, `UnitsService`, `DevicesService` (register with atomic replacement, list, rename, revoke, restore, replace, heartbeat), `HealthController`.
- **Tests:** `apps/api/test/harness.ts` boots the Nest app with an overridden config against PGlite (migration applied, `pos_app` created, socket server, real Prisma). `phase2-auth.test.ts` passes 10 tests: health, scenario A registration (roles, permissions, trial, sync head, change_log, audit), plan seeds, validation/duplicates, Idempotency-Key, login/refresh reuse/logout/lockout, password reset, invitations + expiry + `staff.max`.
- **Docs:** ADR-55 added (cookie/CSRF names, dev token exposure, settings GET shape, device challenge for unknown ids, member ids in actor columns, initial `bootstrap_status=PENDING`); AGENTS.md and MASTER_CONTEXT.md updated.
- **Verification:** `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` pass (api 14 tests: 10 Phase 2 auth + 4 migration; domain 64, validation 18, local-db 20).

## Important decisions
docs/DECISION_LOG.md.

## Open questions
MASTER_CONTEXT.md §9.

## Known limitations
Greenfield assumption; nothing validated against real code or hardware; the original master prompt was not available. Docker/real PostgreSQL were not available in the implementation environment, so the initial migration and RLS are verified with PGlite (PostgreSQL-compatible WASM) rather than a running PostgreSQL server. Phase 0 device and browser spikes remain undone. No frontend or NestJS application modules exist yet.

## Last completed stage
Documentation completion review; roadmap Phase 1 foundations implemented (Phase 0 still open).

## Next task
Owner confirmations, roadmap Phase 0 spikes, then Phase 2 (identity, organization and devices API).
