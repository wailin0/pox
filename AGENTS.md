# AGENTS.md

Instructions for any AI model or coding agent (Claude, Gemini, Codex, DeepSeek or another) and for people working on the Offline-First SaaS POS Platform. This is the single source of these rules; `CLAUDE.md` and `GEMINI.md` only point here.

**If your tool does not load this file by itself** (for example a plain chat window), paste or upload it first, then `MASTER_CONTEXT.md` and the documents for your task. Do not assume you have read a file you were not given.

## Project

A multi-tenant, offline-first Point of Sale SaaS for Myanmar retail. PWA first, desktop later. English and Burmese. MMK first.

**Current state:** the documentation set is complete (24 files). Roadmap **Phase 1 foundations** are committed: pnpm/Turborepo workspace, `packages/domain`, `packages/validation`, `packages/local-db` and the `apps/api` Prisma schema + initial SQL migration (RLS, grants, CHECKs, tested on PGlite). **Phase 2 is in progress** in `apps/api/src`: a NestJS 11 API with Prisma 6 + `@prisma/adapter-pg`, RFC 9457 errors, request ids, Argon2id secrets, ES256 tokens, refresh-cookie rotation with CSRF, rate limiting, idempotency keys, tenant/platform transactions (`pos_app` + `set_config`), change recorder (`change_log`), audit log, plan seeding + entitlement enforcement, and modules for auth, platform auth, organizations, branches, staff/invitations, roles/permissions, settings, tax rates, units, devices (register/list/rename/revoke/restore/replace, challenge/token, heartbeat) and health. Integration tests run the real Nest app against PGlite over its PostgreSQL socket as `pos_app`; auth/registration/login/refresh/reset/invitations pass (10 tests). Still to do for Phase 2: org/branch/staff/roles/settings/tax/unit/device integration tests, the two-tenant suite covering every endpoint, scenarios AV/AY, then docs/commit. No `apps/web`, `apps/admin`, `sync-engine`, `ui`, `i18n`, `printing` or sync pull/push yet. Roadmap Phase 0 device/hardware work is still open.

## Read before working

1. `MASTER_CONTEXT.md` — summary and decisions awaiting confirmation.
2. `docs/IMPLEMENTATION_ROADMAP.md` — find the current phase.
3. The documents for your area:

| Area | Documents in `docs/` |
|---|---|
| Any write path | OFFLINE_ARCHITECTURE, SYNC_ENGINE, CONFLICT_RESOLUTION |
| Data model | DATABASE_SCHEMA, DATABASE_RELATIONSHIPS |
| Server | API_SPECIFICATION, SECURITY, SYSTEM_ARCHITECTURE |
| UI | UI_UX_DESIGN_GUIDELINES, DESIGN_SYSTEM, RESPONSIVE_DESIGN, I18N_GUIDELINES |
| Devices, plans | DEVICE_MANAGEMENT, SUBSCRIPTION_AND_PRICING |
| Tests, release | TESTING_STRATEGY, OFFLINE_FEATURE_MATRIX, DEPLOYMENT |

## Invariants: never break these

1. A sale is complete when its IndexedDB transaction commits.
2. Business records and their sync operation are written in one local transaction.
3. The server applies each `opId` exactly once.
4. Real sales, payments and stock movements are never rejected for business rules. Accept and flag.
5. Unsynced data is never deleted automatically.
6. Stock and balances are derived from append-only ledgers.
7. Sales are immutable; corrections are new records.
8. Tenant comes from credentials, never from a request body.

If a task requires breaking one, stop and ask.

## Stack

React 19, TypeScript, Vite, Tailwind, shadcn/ui, React Router, Zustand, TanStack Query (online screens only), React Hook Form, Zod, i18next, Workbox, Dexie. NestJS, Prisma, PostgreSQL. pnpm and Turborepo.

```
apps/web  apps/api  apps/admin  apps/desktop (future)
packages/domain  validation  local-db  sync-engine  ui  i18n  printing
docs/  scripts/
```

### Commands (Node 24, pnpm 10)

```bash
pnpm install                 # workspace dependencies
pnpm check                   # lint + typecheck + test (turbo)
pnpm lint                    # eslint .
pnpm typecheck               # tsc across packages (needs package builds first)
pnpm test                    # vitest across packages
pnpm build                   # tsc builds to dist/
pnpm format:check            # prettier check
pnpm --filter @pos/domain test        # one package: @pos/domain, @pos/validation, @pos/local-db, @pos/api
DATABASE_URL=postgresql://u:p@localhost:5432/db pnpm --filter @pos/api prisma:validate
```

API migration tests run on PGlite with the `citext` and `pg_trgm` contrib extensions, so no PostgreSQL server is needed for `pnpm test`. They exercise RLS through a non-owner `pos_app` role. Add new commands here when new apps or packages are created.

## Conventions

- IDs: UUIDv7 from the client.
- Money: integer minor units. Quantity: `qtyMilli` in TypeScript and JSON, `numeric(14,3)` in SQL. Rates: basis points (`rateBp`). Never floating point.
- PostgreSQL `snake_case` plural tables; TypeScript, JSON and Dexie `camelCase`.
- Times: UTC ISO 8601; `businessDate` uses the branch time zone.
- Errors: typed codes, translated on the client.
- Use the glossary in PRODUCT_REQUIREMENTS §2 (Organization, Branch, Member, Device, Variant, Operation, Outbox).

## Code rules

- Components never import Dexie or repositories. Services own transactions.
- Inside a Dexie transaction, await only Dexie calls. Compute ids and totals first.
- Never await the network in a POS action.
- Calculations live in `packages/domain` and are shared with the server.
- Every tenant table has composite foreign keys and Row Level Security.
- Never add a database constraint that could reject a legitimate offline action.
- Never edit a released Dexie `version()` block or clear `syncOperations`.
- No `dangerouslySetInnerHTML`, no `$queryRawUnsafe`, no runtime CDN scripts.
- No hardcoded UI strings or raw colour values.
- Never log passwords, PINs, tokens, full payloads or customer contacts.

## Adding or changing an operation

1. Add the type to SYNC_ENGINE §1.1 and its Zod schema (bump `payloadVersion` if the shape changes; the server ships first).
2. Write the local service: validate, compute, one transaction with the outbox row.
3. Write the server handler in the owning module; record `change_log` rows.
4. Define conflict behaviour in CONFLICT_RESOLUTION and permissions in SECURITY §3.
5. Update OFFLINE_FEATURE_MATRIX and add tests, including lost response and restart.

## Conflict type codes

`FIELD_CLASH`, `NEGATIVE_STOCK`, `STOCKTAKE_OVERLAP`, `OVER_RETURN`, `OVER_RECEIPT`, `CREDIT_LIMIT_EXCEEDED`, `ACTOR_NOT_PERMITTED`, `CLOCK_SKEW`, `TOTAL_MISMATCH`, `DUPLICATE_BARCODE`, `DUPLICATE_SKU`, `POSSIBLE_DUPLICATE`, `LATE_CASH_MOVEMENT`, `DISCOUNT_LIMIT_EXCEEDED`, `ENTITLEMENT_EXCEEDED`. Define new codes here and in CONFLICT_RESOLUTION.

## Definition of done

- Tests for the change pass, and the invariants in TESTING_STRATEGY §2 hold.
- Works offline where the feature matrix says it does, including after a restart.
- `en` and `my` strings; keyboard and accessibility checks.
- Documents updated in the same change; design changes get an ADR.

## Ask the owner before

Changing an invariant or a money rule, adding a paid service or wallet integration, adding a destructive migration, or changing a `Proposed` ADR listed in MASTER_CONTEXT §9.
