# Implementation Roadmap

Phases describe **implementation** order. They are not the documentation "stages" in DOCUMENTATION_PROGRESS.md. No application code exists yet.

Feature IDs `F01–F41` are defined in OFFLINE_FEATURE_MATRIX.md and scenarios `A–AZ` in TESTING_STRATEGY.md §4.

## 1. Rules for every phase

1. Keep the invariants in PROJECT_PLAN.md §4.
2. A phase ends only when its exit scenarios pass in CI (manual ones on the reference device) and all earlier scenarios still pass.
3. Every new write uses the pattern: validate, compute, then one local transaction with its outbox row.
4. Every new endpoint gets a two-tenant isolation test.
5. New UI strings ship in `en` and `my`.
6. A change of design is recorded in DECISION_LOG.md and the affected document in the same pull request.

## 2. Phase overview

```mermaid
flowchart LR
  P0["0 Assess and prove"] --> P1["1 Foundations"] --> P2["2 Identity and devices"] --> P3["3 Offline shell"]
  P3 --> P4["4 Sync core"] --> P5["5 Catalog"] --> P6["6 Selling"] --> P7["7 Stock and money"]
  P7 --> P8["8 Recovery and reports"] --> P9["9 SaaS"] --> P10["10 Pilot and release"] --> P11["11 After MVP"]
```

| Phase | Features | Exit scenarios |
|---|---|---|
| 0 | — | — |
| 1 | — | invariant and money property tests |
| 2 | — | A, AV, AY |
| 3 | F01–F03, F41 (shell and session) | B, C, D, E, AO (bootstrap part) |
| 4 | — | S, T, U, V, W, Z, AA, AB, AG, AK, AM |
| 5 | F04–F14, S07, S09 | F, G, Y, AR, AS |
| 6 | F17, F18, F20–F30, F37, F38, F40, S03 | H, I, J, L, M, Q, X, AD, AH, AJ, AL, AT, AU |
| 7 | F15, F19, F31–F36, S01, S02, S04–S06 | K, N, O, P, AO, AW, AX |
| 8 | F39 | R, AC, AE, AI, AN, AP, AQ |
| 9 | — | AF, AZ |
| 10 | all MVP | A–AZ together |
| 11 | F16 and future items | defined per item |

## 3. Phases

### Phase 0 — Assess and prove the risky parts
- Repeat the repository assessment (PROJECT_PLAN.md §1) if code exists.
- Get the product owner's confirmation of the `Proposed` ADRs (DECISION_LOG §7).
- Buy the reference device, a 58 mm and an 80 mm printer and a barcode scanner.
- Spikes, each with a written result: strict-durability commit time and power-cut behaviour; 10,000-variant search; Argon2id WASM unlock time; browser automation that blocks service worker requests when offline; Burmese receipt printing; Zawgyi detection and conversion; scanning with a Burmese keyboard active; storage persistence on Android and iOS.

**Exit:** NFR-01 to NFR-04 are shown to be achievable, or the targets or design are changed by a new ADR.

### Phase 1 — Foundations
- pnpm and Turborepo layout (SYSTEM_ARCHITECTURE.md §5), lint rules (import ban, no unsafe raw SQL), CI, Docker Compose for development.
- `packages/domain`: money, quantity, tax, discount allocation, rounding, permissions (OFFLINE_ARCHITECTURE.md §3.1).
- `packages/validation`: DTOs and operation payloads.
- Prisma schema, hand-written RLS and special indexes; Dexie `version(1)`; migration test harness.

**Exit:** calculation vectors and property tests pass; an empty database migrates; a cross-tenant query returns nothing.

### Phase 2 — Identity, organization and devices (online)
- Register, login, refresh, password reset, invitations.
- Organizations, branches, staff, roles, permissions, settings, tax rates, units.
- Device registration, challenge and token, revocation flag, heartbeat.
- Seed plans and enforce `devices.max`, `staff.max`, `branches.max` on the server.
- Change recorder writes `change_log` for every write from the start.

Until Phase 8 adds quarantine, a revoked device locks and keeps its data.

**Exit:** scenarios A, AV, AY; two-tenant suite covers every endpoint.

### Phase 3 — Offline application shell
- PWA install, full precache, self-hosted fonts, i18n.
- Snapshot, paged bootstrap and verification, including expense categories.
- PIN unlock, lockout, switch staff, auto-lock, freshness policy, clock rollback detection.
- `syncOperations` table and the atomic write helper (`audit.record` is the first operation).
- Design system basics and navigation.

**Exit:** B, C, D, E. Add automated tests for the 14-day and 30-day freshness limits and for clock rollback.

### Phase 4 — Sync core
- Outbox states, batching, backoff, single runner, triggers, status indicator.
- Push processing with organization lock, idempotency and result statuses.
- Pull, checkpoints, rebase, watermark overlay, `410` and `426` handling.
- Conflict records and field merge.
- Walking skeleton: `customer.create` and `customer.update` from device to server to a second device.
- Simulation harness with fault injection.

**Exit:** S, T, U, V, W, Z, AA, AB, AG, AK, AM with the skeleton operations. Invariants in TESTING_STRATEGY.md §2 that apply are asserted.

### Phase 5 — Catalog
- Categories, products, variants, units, barcodes, prices, images (upload, then attach).
- Local search index, scanner input, cloud admin catalog screens.

**Exit:** F (within targets), G (the "sell" step is closed in Phase 6), Y.

### Phase 6 — Selling
- Cash sessions and cash movements.
- Customers, including credit sales.
- Cart, hold and resume, discounts, tax, all payment methods, split.
- Atomic checkout, receipt numbers, stock movements, receipts and printing, history.

**Exit:** H, I, J, L, M, Q, X, AD, AH, AJ, AL.

### Phase 7 — Stock, purchasing and money
- Returns, refunds, void.
- Adjustments, damage, expiry, stock count.
- Suppliers, purchases, receiving, payments, moving average cost.
- Customer payments, expenses.
- Server permission checks and business-rule flags for all of the above.

**Exit:** K, N, O, P; conflict scenarios C1–C11 (CONFLICT_RESOLUTION.md §6) have tests.

### Phase 8 — Recovery, review and reports
- Conflict review screen, quarantine, backup export and import, recovery mode.
- Server restore runbook and `sync_epoch` handling.
- Local and cloud reports, owner dashboard (define its content first), audit log view.

**Exit:** R, AC, AE, AI, AN, AP, AQ; one successful restore drill.

### Phase 9 — SaaS and platform operations
- Plans, trial, lifecycle, entitlement token, limits and downgrade behaviour.
- Manual payment submission and `apps/admin` operator console with TOTP.

**Exit:** AF, AZ; an approve and a reject path tested end to end.

### Phase 10 — Hardening, pilot and release
- Performance with 10,000 variants and 50,000 sales, accessibility audit (WCAG 2.2 AA), security review, Burmese review by a native speaker.
- Production deployment, monitoring, backups (DEPLOYMENT.md).
- Pilot in at least 3 shops for 2 weeks with daily reconciliation.

**Exit:** release criteria in TESTING_STRATEGY.md §6.

### Phase 11 — After MVP
Stock transfers (F16), batch and expiry tracking (move earlier if pharmacy launches first), restaurant features, payment gateways, Tauri desktop with SQLite, ESC/POS printing, multi-currency, merging duplicate customers, CSV import, advanced analytics. Each needs its own design update before coding.

## 4. Main risks

| Risk | Where handled | Response |
|---|---|---|
| Lost or duplicated sales | Phase 4 | No selling features before the sync suite is green |
| Browser evicts or loses data | Phases 0, 3, 8 | Persistent storage, visible pending count, backup export |
| Slow reference hardware | Phase 0 | Measure before building the UI |
| Burmese text and printing | Phase 0 | Spike early |
| Tax or receipt law unknown | Phase 0 | Local accountant; tax stays configurable |
| Server restore loses acknowledged work | Phase 8 | Epoch procedure and drill |

## 5. Readiness and blockers (2026-12-29)

**Verdict: ready to start Phases 0–4. Later phases are conditional on the confirmations below.** This is a review of documents only; nothing has been run against code or hardware.

| Needed before | Blocker or gate | Owner |
|---|---|---|
| Phase 2 | Owner email requirement (ADR-48) | Product owner |
| Phase 3 | Phase 0 spikes meet NFR-01 to NFR-04, storage persistence and Argon2id timing | Engineering |
| Phase 5 | Price permissions (ADR-43) | Product owner |
| Phase 6 | Credit, payment and discount policy (ADR-41, 45); stock and rounding defaults (Q3, Q4) | Product owner |
| Phase 8 | Quarantine approver (ADR-44), dashboard (ADR-47) | Product owner |
| Phase 9 | Plans and prices (Q6) | Product owner |
| Pilot | Tax and receipt law (Q2), data residency (Q7) | Accountant, counsel |

Still to be produced during implementation, from these documents: Prisma schema, Zod schemas and OpenAPI. Treat any gap found while writing them as a documentation defect and fix it here.

Not verified: coverage against the original master prompt, and any existing repository.
