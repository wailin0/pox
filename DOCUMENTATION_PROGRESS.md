# Documentation Progress

Last updated: 2026-12-30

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

Completed all MVP software phases (Phases 2–9) across all 10 workspace packages and apps:

- **Phase 2 closed (`apps/api`):** Added `phase2-org-devices.test.ts` (org, branch, staff, roles, settings/tax/units scenario AY, device lifecycle/heartbeat/atomic replacement scenario AV, platform TOTP auth) and `phase2-isolation.test.ts` (two-tenant isolation across every Phase 2 endpoint).
- **Phases 4–9 backend (`apps/api/src`):** Added Sync Core (`sync/` with all 39 MVP operation handlers, field-by-field merge, C1–C11 conflict flags, idempotency, pull, resumable bootstrap, signed quarantine upload & owner review, recovery import, conflict resolution), Catalog & Images (`catalog/`), Customers & Suppliers (`parties/`), Fact Read endpoints & Expense Categories (`facts/`), Reports & Owner Dashboard (`reports/`), Audit Logs (`audit/audit.controller.ts`), and SaaS Subscriptions + Manual Payment Verification + Platform Operator APIs (`subscriptions/`). Added `phase4-sync.test.ts` and `phase5-9-api.test.ts` (28 API tests total passing on PGlite RLS as `pos_app`).
- **Shared packages:** Added `@pos/i18n` (en/my catalogs across 10 namespaces, 985 keys/locale, Zawgyi detection/conversion, MMK/date/phone formatters; 17 tests), `@pos/printing` (58/80 mm escaped HTML, thermal text & ESC/POS formatters, iframe print adapter; 12 tests), `@pos/sync-engine` (client sync engine, Web Locks single-runner, batching/backoff, device crypto, push/pull/rebase/watermark, bootstrap, quarantine upload, AES-GCM backup export/import, offline PIN lockout/freshness/clock-rollback; 24 tests), and `@pos/ui` (Design System CSS tokens + 16 accessible React 19 primitives; 20 tests).
- **Frontend apps:** Added `@pos/web` (React 19 + Vite + Workbox offline-first POS PWA covering Phases 3–9 with demo mode; 4 E2E offline service tests) and `@pos/admin` (Platform Operator Console with TOTP login, payment verification queue, tenant organizations overview; 9 tests).
- **Verification:** `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (216/216 tests across all 10 packages/apps), and `pnpm build` (including Vite + Workbox PWA builds) all pass.

## Deployment (2026-12-30)

Hosted demo/pilot on Vercel + Neon PostgreSQL:

- **Database:** Neon PostgreSQL 18 (`ap-southeast-1`, Singapore). Created non-owner login role `pos_app` (`NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`), applied baseline migration as `neondb_owner` via `prisma migrate deploy` (72 tables, 62 RLS policies, grants applied; `audit_logs` append-only for `pos_app`). Runtime uses the pooled `pos_app` URL.
- **Vercel projects:** `pos-api` (root `apps/api`, Node 24, `sin1`, serverless function `apps/api/api/index.js` wrapping NestJS, build runs `prisma generate` then `tsc`), `pos-web` (root `apps/web`, Vite + PWA), `pos-admin` (root `apps/admin`, Vite). Deployment Protection disabled on all three.
- **URLs:** API https://pos-api-roan-rho.vercel.app, POS PWA https://pos-web-two-bice.vercel.app, admin console https://pos-admin-hazel.vercel.app. Web and admin rewrite `/v1/:path*` to the API origin; SPA fallback rewrites to `index.html`.
- **Config:** `apps/api/vercel.json`, `apps/web/vercel.json`, `apps/admin/vercel.json`; API env vars `DATABASE_URL` (secret), `JWT_PRIVATE_JWK` (secret), `JWT_PUBLIC_JWK` (secret), `JWT_KID=prod-1`, `WEB_ORIGINS` set to the two frontend URLs; dev tokens disabled.
- **Verified live:** `/v1/health/ping` (204 on API, web and admin), registration 201 (including seed/RBAC/trial), login 200, refresh 200 with CSRF + allowed Origin, refresh from disallowed Origin 403, SPA routes and `sw.js` serve.
- **Docs:** DEPLOYMENT.md §10 added; AGENTS.md and MASTER_CONTEXT.md updated. Caveats: in-memory rate limiting/idempotency are per serverless instance; no mailer (production password-reset/invitation tokens not delivered); function max duration 60 s.

## Important decisions
docs/DECISION_LOG.md.

## Open questions
MASTER_CONTEXT.md §9.

## Known limitations
Database integration tests run against PGlite (PostgreSQL-compatible WASM with `citext`, `pg_trgm`, and RLS as `pos_app`) rather than a running PostgreSQL server. Phase 0 physical hardware spikes (Android reference tablet, thermal printers, barcode scanner), native Burmese speaker review, and Phase 10 live 3-shop pilot remain operational pre-launch tasks.

## Last completed stage
Roadmap Phases 1–9 MVP software implementation complete and verified (216/216 tests passing); deployed to Vercel (API + web PWA + admin) with Neon PostgreSQL.

## Next task
Owner confirmations (`MASTER_CONTEXT.md §9`), Phase 0 reference-device hardware spikes, and Phase 10 production hardening & pilot (native copy review, WCAG audit, real-device benchmark, backup/restore drill, 3-shop pilot).
