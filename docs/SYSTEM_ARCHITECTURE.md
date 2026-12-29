# System Architecture

## 1. High level

```mermaid
flowchart LR
  subgraph Device["Registered device"]
    UI["React PWA"] --> SVC["Use-case services"]
    SVC --> REPO["Repositories"]
    REPO --> IDB[("IndexedDB")]
    SYNC["Sync engine"] <--> IDB
    SW["Service worker: app shell cache"]
  end
  subgraph Cloud
    NG["Nginx TLS"] --> API["NestJS modular monolith"]
    API --> PG[("PostgreSQL")]
    API --> S3[("Object storage")]
  end
  SYNC <-->|"push operations, pull changes"| NG
  ADMIN["Cloud web admin, online only"] --> NG
```

The **UI talks only to the local database** for POS work. The sync engine is the only POS component that talks to the server for business data.

## 2. Two write paths, one domain

| Path | Used by | Mechanism |
|---|---|---|
| Device writes | POS app, all business actions | Local transaction + outbox → `POST /v1/sync/push` |
| Online writes | Cloud admin, account, staff, roles, devices, subscription | REST endpoints |

Both paths call the same server domain services, and both record every change in `change_log`, so devices receive it. Sales, returns, payments and stock movements have **no** REST create endpoint.

## 3. Frontend

```mermaid
flowchart TD
  C["Components (features/*/components)"] --> H["Hooks (features/*/hooks)"]
  H --> S["Services: checkout, returns, receiving"]
  H --> Q["Query functions (live, read only)"]
  S --> D["packages/domain: money, tax, stock, rules"]
  S --> R["packages/local-db: repositories"]
  Q --> R
  R --> DX["Dexie"]
  E["packages/sync-engine"] --> R
  E --> T["HTTP transport"]
```

Rules:
- Components never import Dexie or repositories. ESLint `no-restricted-imports` enforces it.
- Services own transaction boundaries. Repositories never start a business transaction on their own.
- Local reads use `useLiveQuery` inside hooks, so the UI updates after commits and pulls.
- **TanStack Query** is only for online screens (subscription, devices, cloud reports). It never caches POS data.
- **Zustand** holds session (current member, lock state), cart draft mirror, UI preferences and sync status. Anything that must survive restart is in IndexedDB.
- **Zod** validates forms, server responses and operation payloads. Schemas are shared with the server.
- React Router routes are lazy-loaded, but the service worker precaches **all** chunks so no route fails offline.

## 4. Backend

```mermaid
flowchart TD
  GW["Controllers, guards, validation"] --> IAM["auth, organizations, access"]
  GW --> DEV["devices"]
  GW --> SYNC["sync"]
  GW --> SUB["subscriptions"]
  SYNC --> CAT["catalog"]
  SYNC --> SALES["sales"]
  SYNC --> INV["inventory"]
  SYNC --> PARTY["customers, suppliers"]
  SYNC --> PUR["purchasing"]
  SYNC --> FIN["expenses, cash"]
  SALES --> INV
  PUR --> INV
  CAT --> CHG["change recorder"]
  SALES --> CHG
  INV --> CHG
  PARTY --> CHG
  PUR --> CHG
  FIN --> CHG
  CHG --> PG[("PostgreSQL")]
  RPT["reporting"] --> PG
  AUD["audit"] --> PG
```

- `sync` authenticates the device, checks idempotency and dispatches each operation type to a handler exported by the owning module. It contains no business rules.
- Modules call each other through exported services, not each other's tables.
- Every write runs in one PostgreSQL transaction containing: business rows, projections, `change_log` rows and the idempotency record.
- Background jobs (email, image processing, report rollups) use a PostgreSQL-backed queue at first. Redis is added only when measurements require it.

## 5. Repository layout

```
apps/web        PWA (POS and cloud admin routes)
apps/api        NestJS; prisma/ lives here
apps/admin      Platform operator console (Phase 9)
apps/desktop    Tauri 2 shell (future)
packages/domain      money, quantity, tax, pricing, permissions, pure rules (client and server)
packages/validation  Zod schemas: DTOs and operation payloads
packages/local-db    Dexie schema, migrations, repositories
packages/sync-engine outbox, push, pull, overlay, backoff
packages/ui          design system components
packages/i18n        catalogs and formatters
packages/printing    receipt model and renderers
docs/  scripts/
```

Deviations from the suggested layout: `repositories` is merged into `local-db`; `permissions` and shared types live in `domain`; `database`/`prisma` sits in `apps/api` because only the server uses it. Fewer packages, same boundaries.

## 6. Cross-cutting conventions

| Topic | Rule |
|---|---|
| IDs | UUIDv7 from the client; server accepts client IDs after tenant checks |
| Naming | PostgreSQL `snake_case` plural tables; TypeScript, JSON and Dexie fields `camelCase`; Dexie tables `camelCase` plural |
| Money | Integer minor units, field suffix none (`total`, `unitPrice`), always with organization currency |
| Quantity | `qtyMilli` in TS/JSON, `quantity NUMERIC(14,3)` in SQL |
| Rates | Basis points, `rateBp` (500 = 5%) |
| Time | UTC ISO 8601 instants; `businessDate` (`YYYY-MM-DD`) computed in the branch time zone |
| Errors | Typed codes, translated on the client |

## 7. Failure containment

| Failure | Effect on selling |
|---|---|
| Internet down | None |
| API or database down | None; outbox grows |
| Device token expired | None; renewed silently when online |
| Subscription lapsed | None (see SUBSCRIPTION_AND_PRICING.md) |
| Sync operation rejected | None; flagged for attention |
| Device revoked | Selling locks once the device learns of it; unsent work goes to review |
| Local storage full | **Checkout fails visibly.** It is never reported as saved. |

## 8. Scale path
Start with one API instance and one PostgreSQL. Sync writes are serialized **per organization** (see SYNC_ENGINE.md §5), so organizations do not block each other. Later: more API instances, read replica for reports, partition `change_log`, `sync_operations` and `audit_logs` by time.
