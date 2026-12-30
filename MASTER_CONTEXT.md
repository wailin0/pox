# Master Context

Single entry point for a new person or session. Details live in `docs/`; where this summary and a document differ, the document wins.

Last updated: 2026-12-30.

## 1. Source of requirements

The original master prompt was **not** in the files handed to the final documentation session. Requirements here are those recorded in PRODUCT_REQUIREMENTS.md, PROJECT_PLAN.md and the other documents, plus the handoff instructions. If you have the master prompt, compare it with this set, especially the phase plan in IMPLEMENTATION_ROADMAP.md and the decision record format.

## 2. Product

General-purpose, offline-first SaaS Point of Sale for Myanmar retail: mini marts, grocery, pharmacy, beauty, clothing, electronics, wholesale; cafes and restaurants later. Web/PWA first, Tauri 2 desktop later. English and Burmese, MMK first.

Conditions: unreliable internet, power cuts, shared devices, Zawgyi legacy text, mostly cash with KBZPay and WavePay, informal customer credit.

Users: owner, manager, cashier, stock clerk, platform operator.

## 3. Requirements

**MVP:** one organization; one branch per device; multiple devices; registration and bootstrap; offline PIN login; catalog; POS with cash, manual digital, split and credit payments; browser receipts; returns and refunds; inventory ledger and adjustments; customers; suppliers and purchases; expenses; cash sessions; local reports; sync with conflict records; basic cloud reports; plans with manual payment verification.

**After MVP:** transfers, batch and expiry, restaurant features, gateways, desktop, ESC/POS, multi-currency, advanced analytics.

**Out of scope:** accounting and tax filing, payroll, e-commerce, official wallet or bank APIs, table management, loyalty.

**Key targets:** offline start ≤ 3 s; search ≤ 100 ms; scan ≤ 150 ms; checkout commit ≤ 300 ms (p95, 10,000 variants, 50,000 sales); at least 30 days of offline selling; WCAG 2.2 AA; RPO ≤ 5 min; RTO ≤ 4 h.

**Offline rules:** no POS action waits for the network; retries have one effect; the UI separates "saved on this device" from "sent"; a device is not offline-ready until bootstrap is verified. All 41 offline operations, plus supplementary writes S01–S09, are in OFFLINE_FEATURE_MATRIX.md.

## 4. Invariants

1. Local commit completes a sale.
2. Business records and operation commit together.
3. Exactly-once effect per `opId`.
4. Facts are never discarded.
5. Unsynced data is never deleted automatically.
6. Ledgers, not counters.
7. Sales are immutable.
8. Tenant comes from credentials.

## 5. Architecture decisions

Full records: docs/DECISION_LOG.md.

| Topic | Decision | ADR |
|---|---|---|
| Local store | IndexedDB (Dexie) is primary | 01, 03 |
| Platforms | PWA first, Tauri later | 02 |
| Server | NestJS modular monolith, Prisma, PostgreSQL | 04 |
| Repository | pnpm, Turborepo, shared domain and schemas | 05 |
| Data | UUIDv7, integer money and quantity, ledgers, immutable sales | 06, 07, 15, 16 |
| Constraints | None that can lose offline work; deterministic ids | 18, 19 |
| Tenancy | Composite keys and RLS | 20 |
| Sync | Outbox of operations, idempotency, organization lock, change feed, watermark overlay | 08–13 |
| Conflicts | Accept and flag facts; field merge for state | 14, 17 |
| Restore | New sync epoch | 29 |
| Access | Device key; offline PIN; no local encryption in MVP | 21–23 |
| Business | Never block selling; manual payments | 24, 25 |
| Naming | Only `device_sync_states` | 26 |
| Frontend data | TanStack Query online only | 27 |
| Hosting | One VPS first | 28 |
| Quarantine | Signed batch, single-use challenge, human review, discard is final | 37, 44 |
| Catalog and settings | Expense categories in bootstrap; images by hash; closed setting keys | 31, 38, 39 |
| Permissions | Discount limits, credit and payment codes, separate price and cost codes | 40, 41, 43, 45 |
| Contracts | DTO mapping, schema gaps closed, payload catalogue, batch limits | 42, 46, 50 |
| Contracts detail | Quantity/cost suffixes, return reason and purchase items working defaults | 53 |
| Calculations | Half away from zero on BigInt; order shares largest remainder; cumulative return refunds | 52 |
| Database access | RLS with `NULLIF(app.org_id)` + `app.platform` for operator routes; `pos_app`; append-only `audit_logs` | 54 |
| Accounts and devices | Owner email required; atomic device replacement | 48, 49 |
| Dashboard | Defined content | 47 |

## 6. How it fits together

- **Write:** validate → compute → one Dexie transaction (records and outbox) → show receipt → sync later.
- **Push:** at most 100 operations or 512 KB in `deviceSeq` order; one server transaction each, lock first. Results: `APPLIED`, `APPLIED_WITH_CONFLICT`, `DUPLICATE`, `BLOCKED`, `RETRY`, `NOT_PROCESSED`, `REJECTED`.
- **Pull:** after push, never with an unknown outcome pending; page and checkpoint saved together.
- **Stock and balances:** server value plus local ledger entries newer than the row's `lastSeq`.
- **Online only:** account, staff, roles, devices, subscription, cross-branch reports, conflict resolution, recovery.
- **Plans:** Free 0, Solo 9,900, Pro 19,900, Business 49,900, Enterprise 99,000+ MMK per month (proposed).

## 7. Completed files

Root: AGENTS.md, GEMINI.md, PROJECT_PLAN.md, CLAUDE.md, MASTER_CONTEXT.md, DOCUMENTATION_PROGRESS.md.

`docs/`: PRODUCT_REQUIREMENTS, SYSTEM_ARCHITECTURE, DATABASE_SCHEMA, DATABASE_RELATIONSHIPS, OFFLINE_ARCHITECTURE, SYNC_ENGINE, CONFLICT_RESOLUTION, OFFLINE_FEATURE_MATRIX, API_SPECIFICATION, DEVICE_MANAGEMENT, SECURITY, SUBSCRIPTION_AND_PRICING, UI_UX_DESIGN_GUIDELINES, DESIGN_SYSTEM, RESPONSIVE_DESIGN, I18N_GUIDELINES, TESTING_STRATEGY, DEPLOYMENT, IMPLEMENTATION_ROADMAP, DECISION_LOG (all `.md`).

Implementation (roadmap Phase 1 foundations, 2026-12-29):
- Workspace: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, `.github/workflows/ci.yml`, `docker-compose.yml`, `scripts/dev-db-init.sql`.
- `packages/domain`: money, quantity, tax, sale/discount/return calculations, permissions; calculation vectors and property tests.
- `packages/validation`: Zod primitives, enums, DTOs, settings key catalogue and operation payload schemas.
- `packages/local-db`: Dexie `version(1)` (51 tables), UUIDv7, append-only migration registry, outbox helper with local-transaction guard.
- `apps/api`: `prisma/schema.prisma` (71 models), `prisma/migrations/20261229000000_init/migration.sql` (CHECKs, special indexes, RLS, grants), PGlite migration/isolation tests.

Phases 2–9 MVP software implementation completed (2026-12-30):
- `apps/api`: Complete NestJS 11 backend covering Phase 2 (identity, organizations, branches, staff, roles, settings, tax rates, units, devices, platform TOTP auth, two-tenant isolation + AV/AY), Phase 4–8 Sync Core (push with all 39 MVP operation handlers, field merge, C1–C11 conflict flags, pull, resumable bootstrap, signed quarantine upload & review, recovery import, conflict resolution), Catalog & Images (ADR-38), Customers & Suppliers, Fact Read endpoints & Expense Categories, Reports & Owner Dashboard, Audit Logs, and Phase 9 Subscriptions, Manual Payments & Platform Operator APIs. 28 integration/migration tests pass against PGlite RLS as `pos_app`.
- `packages/sync-engine`: Client sync engine, Web Locks single-runner, batching/backoff, device key crypto & challenge renewal, push/pull/rebase/watermark overlay, resumable bootstrap, signed quarantine upload, AES-GCM encrypted backup export/import, offline PIN lockout/freshness/clock-rollback. 24 tests pass.
- `packages/i18n`: `en` & `my` catalogs across all 10 namespaces (985 keys/locale, strict parity), MMK/date/phone formatting, Zawgyi detection/conversion & Burmese search normalization. 17 tests pass.
- `packages/printing`: 58 mm & 80 mm escaped HTML, plain-text thermal & ESC/POS receipt formatters, browser iframe print adapter. 12 tests pass.
- `packages/ui`: Design System CSS tokens (`tokens.css`) and 16 accessible React 19 UI primitives with zero raw hex values. 20 tests pass.
- `apps/web`: Complete offline-first React 19 + Vite + Workbox PWA (onboarding/bootstrap/demo mode, PIN lock, POS terminal, sales history/returns, catalog, inventory, customers/suppliers, cash sessions/purchases/expenses, local & cloud reports, sync/conflicts/quarantine/backup/settings). Builds with Workbox `sw.js`; 4 offline E2E service tests pass.
- `apps/admin`: Platform operator console (TOTP login, manual payment verification approve/reject queue, tenant organizations overview, `en`/`my`). Builds cleanly; 9 tests pass.
- Deployment (2026-12-30): Vercel projects `pos-api` (serverless NestJS via `apps/api/api/index.js`, region `sin1`, https://pos-api-roan-rho.vercel.app), `pos-web` (https://pos-web-two-bice.vercel.app) and `pos-admin` (https://pos-admin-hazel.vercel.app) with `/v1` rewrites to the API; Neon PostgreSQL (`ap-southeast-1`) migrated as owner with non-owner `pos_app` runtime role (RLS active), pooled `DATABASE_URL`, ES256 JWK env keys, `WEB_ORIGINS` set. Live registration/login/refresh verified. Configs: `apps/*/vercel.json`, docs/DEPLOYMENT.md §10. Caveat: Vercel function in-memory rate limiting/idempotency is per-instance; no mailer in production.

## 8. Remaining tasks

No documentation or MVP software packages are missing. Remaining operational/pilot gates before production launch:

1. Product owner and specialists confirm the items in section 9 (Proposed ADRs, tax/receipt law, data residency).
2. Complete Roadmap Phase 0 physical hardware spikes on the reference Android tablet, 58 mm / 80 mm printers, and barcode scanner.
3. Complete Phase 10 production hardening: native Burmese copy review, WCAG 2.2 AA audit, 10k-variant / 50k-sale benchmark on target hardware, production VPS deployment, restore drill, and 2-week 3-shop pilot.

## 9. Decisions awaiting confirmation

All questions Q1–Q14 have working defaults (DECISION_LOG §7). Only Q12 is closed as a technical decision.

| Item | Default in force | Needed before |
|---|---|---|
| Q14 / ADR-48 owner email | Required | Phase 2 |
| Q11 / ADR-43 pricing permissions | Separate codes; clerks have none | Phase 5 |
| Q9 / ADR-41 credit and payment permissions | Cashier receives payments, cannot give credit | Phase 6 |
| ADR-45 discount limits | 100 / 20 / 5 / 0 % | Phase 6 |
| Q3, Q4 stock and rounding | Allow negative with warning; no rounding | Phase 6 |
| Q5 reference hardware | Android tablet, 3 GB | Phase 0 |
| Q1 first vertical; Q8 history | General retail; 180 days | Phase 5 |
| Q10 / ADR-44 quarantine approver | Owner only | Phase 8 |
| Q13 / ADR-47 dashboard | PRODUCT_REQUIREMENTS §3.10 | Phase 8 |
| Q6 Free versus Solo | As proposed | Phase 9 |
| Q2 tax and receipt law (accountant) | Configurable, off | Pilot |
| Q7 hosting and residency (counsel) | Singapore VPS | Pilot |
| ADR-53 working defaults | `reason_code` bounded text; `purchase.update` replaces full `items`; `audit.record` = event + details | Before the owning phase |
| ADR-54 platform access | `app.platform = 'on'` flag in platform-audience transactions, not a third DB role | Before Phase 12 screens |

## 10. Continuation instructions

1. Read this file, then AGENTS.md, then DOCUMENTATION_PROGRESS.md.
2. Do not regenerate documents. Edit the section that changes.
3. When a design changes, add an ADR and update every affected document. Check database, API, sync and conflict rules together.
4. Update DOCUMENTATION_PROGRESS.md and this file at the end of each session.
5. Keep names consistent with the glossary (PRODUCT_REQUIREMENTS §2).
