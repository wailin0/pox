# Decision Log

Architecture Decision Records (ADRs). To change a decision, add a new ADR that supersedes the old one. Do not rewrite history.

**Provenance.** ADR-01 to ADR-29 record decisions already present in the design documents. They were written up afterwards, so the "Instead of" column names the option not taken, not minutes of a discussion. Only the number ADR-26 was fixed by an earlier reference (DATABASE_SCHEMA.md §3). ADR-30 to ADR-36 were added by the documentation audit on 2026-12-29. ADR-37 onwards come from the completion review on the same date, which checked each of them.

**Status:** `Accepted` = part of the baseline (a technical decision). `Proposed` = applied to the documents as the working default, **needs product owner confirmation**. `Rejected` = considered and not adopted. `Superseded` = replaced by the ADR named.

## 1. Platform

| ADR | Status | Decision and reason | Instead of | Consequence | Detail |
|---|---|---|---|---|---|
| 01 | Accepted | IndexedDB is the operational store; a sale is complete at local commit. Shops must sell through outages. | Server-first with cache | Devices can disagree for a time | OFFLINE_ARCHITECTURE §1 |
| 02 | Accepted | Web PWA first, Tauri 2 later. One codebase reaches existing tablets and phones. | Native app first | Browser storage and hardware limits | OFFLINE_ARCHITECTURE §6 |
| 03 | Accepted | IndexedDB through Dexie, strict durability. | localStorage, SQLite in WASM | No SQL on device; transaction auto-commit needs care | DATABASE_SCHEMA §14 |
| 04 | Accepted | NestJS modular monolith, REST and OpenAPI, Prisma, PostgreSQL. Small team, one transaction across modules. | Microservices | Module boundaries held by convention and review | SYSTEM_ARCHITECTURE §4 |
| 05 | Accepted | pnpm and Turborepo; domain rules and Zod schemas shared by client and server. | Separate repositories | Shared code must run in both | SYSTEM_ARCHITECTURE §5 |

## 2. Data

| ADR | Status | Decision and reason | Instead of | Consequence | Detail |
|---|---|---|---|---|---|
| 06 | Accepted | Client-generated UUIDv7. Records can be created and linked offline. | Server sequences | Server must check tenant ownership of client ids | SYSTEM_ARCHITECTURE §6 |
| 07 | Accepted | Money in integer minor units, quantity in thousandths, rates in basis points. | Floating point | Explicit rounding rules | OFFLINE_ARCHITECTURE §3.1 |
| 15 | Accepted | Stock and balances come from append-only ledgers; stored values are projections. | Mutable counters | Ledger growth; nightly check | DATABASE_SCHEMA §7 |
| 16 | Accepted | Sales are immutable and snapshot names, prices, tax and receipt header. | Editing sales | Corrections are new records | DATABASE_SCHEMA §6 |
| 18 | Accepted | No database constraint that a legitimate offline action could violate. | Unique SKU, barcode, receipt constraints | Duplicates are flagged and need review | DATABASE_SCHEMA §1 |
| 19 | Accepted | Deterministic ids for product units and prices (and inventory rows). | Random ids plus unique index | Natural keys must be stable | DATABASE_SCHEMA §4 |
| 20 | Accepted | Shared schema; composite tenant foreign keys and Row Level Security; tenant from credentials. | Database per tenant | RLS context set in every transaction | DATABASE_SCHEMA §12 |
| 26 | Accepted | One table, `device_sync_states`, covers the required `sync_device_states`. | Two tables | One name to use | DATABASE_SCHEMA §3 |

## 3. Synchronization

| ADR | Status | Decision and reason | Instead of | Consequence | Detail |
|---|---|---|---|---|---|
| 08 | Accepted | Business rows and the outbox operation commit in one local transaction. | Queue written afterwards | Every write path follows one pattern | SYNC_ENGINE §4 |
| 09 | Accepted | Sync business operations, not rows. Server keeps intent and can validate it. | Row replication, CRDT library | Payload versions must stay readable | SYNC_ENGINE §1 |
| 10 | Accepted | At-least-once delivery; exactly-once effect by `opId` and payload hash. | Exactly-once transport | Idempotency records are kept | SYNC_ENGINE §5 |
| 11 | Accepted | A per-organization row lock issues `seq`, so order equals commit order. | Database sequence | Writes serialize per organization; transactions under 50 ms | SYNC_ENGINE §5 |
| 12 | Accepted | Pull from a change log returning current state; 90-day retention. | Full reload, timestamps | Older cursors re-bootstrap | SYNC_ENGINE §6 |
| 13 | Accepted | Watermark overlay for stock and balances. | Remove local entry on acknowledgement | Ledger rows carry `serverSeq` | SYNC_ENGINE §7 |
| 14 | Accepted | Facts are never rejected for business rules; apply and flag. | Reject invalid sales | People must review conflicts | CONFLICT_RESOLUTION §1 |
| 17 | Accepted | Field-level merge against the value the editor saw; server value wins a clash. | Last write wins | Operations carry `base` values | CONFLICT_RESOLUTION §3 |
| 29 | Accepted | A server restore changes `sync_epoch` and jumps `seq`; devices resubmit. | Ignoring the gap | Acknowledged operations kept 30 days or more | SYNC_ENGINE §8.1 |

## 4. Access, security and business

| ADR | Status | Decision and reason | Instead of | Consequence | Detail |
|---|---|---|---|---|---|
| 21 | Accepted | Devices authenticate with a non-extractable ECDSA key; no user refresh token on POS devices. | Stored user token | Lost browser data means re-registration | DEVICE_MANAGEMENT §1 |
| 22 | Accepted | Offline unlock by PIN against an Argon2id verifier; freshness limits privileged actions only. | Online login | Revocation is delayed while offline | OFFLINE_ARCHITECTURE §5 |
| 23 | Accepted | No application-level encryption of IndexedDB in the MVP. | Key stored beside data | Relies on operating system protection | SECURITY §5 |
| 24 | Accepted | Subscription state never blocks selling or uploading recorded work. | Hard lockout | Some leakage accepted | SUBSCRIPTION_AND_PRICING §6 |
| 25 | Accepted | Wallet and bank payments are manual records; subscription payments are verified by an operator. | Gateway integration | Unverified status shown openly | SUBSCRIPTION_AND_PRICING §4 |
| 27 | Accepted | TanStack Query only on online screens; the service worker does not cache API responses. | Cached API as offline data | One source of truth on device | SYSTEM_ARCHITECTURE §3 |
| 28 | Accepted | Docker Compose on one VPS first, AWS later. | Managed cloud from day one | Single point of failure for sync and cloud reports | DEPLOYMENT §2 |

## 5. Audit corrections (2026-12-29)

| ADR | Status | Problem found | Decision applied | Changed |
|---|---|---|---|---|
| 30 | Superseded by 37 | A revoked device cannot get a device token, yet quarantine upload required device authentication. | Quarantine is public and authenticated by a signature over a single-use challenge. | API_SPECIFICATION §9 |
| 31 | Accepted | Expense categories were missing from bootstrap, so existing categories would never reach a new device. | Add them to bootstrap and data class A. | OFFLINE_ARCHITECTURE §4, PRODUCT_REQUIREMENTS §4 |
| 32 | Superseded by 38 | Images could be uploaded, but nothing created the `product_images` record. | Add `POST /products/:id/images`; keep the pending row until it succeeds. | API_SPECIFICATION §5, SYNC_ENGINE §9 |
| 33 | Superseded by 39 | Tax rates, units and settings had no online endpoints. | Add them. | API_SPECIFICATION §3 |
| 34 | Superseded by 40 | A role's discount limit had nowhere to be stored. | Organization setting `sales.discountLimit.{roleId}` in basis points. | SECURITY §3 |
| 35 | Superseded by 41 | Any `customer.manage` holder could set a credit limit, described elsewhere as a manager field. | Setting it also needs `customer.credit`. | API_SPECIFICATION §6 |
| 36 | Superseded by 42 | The API needed data the schema could not hold: subscription plan and months, device storage figures, reset tokens, challenges, idempotency keys. | Add the columns and three tables. | DATABASE_SCHEMA §2, §3, §11 |

## 6. Completion review (2026-12-29)

### 6.1 Review of ADR-30 to ADR-36

| ADR | Finding |
|---|---|
| 30 | Direction correct, but incomplete: no canonical signed message, no purpose binding or expiry rule for challenges, no uniqueness on quarantined rows, no receipt to the device, no rule for discarded operations, and `/sync/recovery` could apply a revoked device's work without review. |
| 31 | Correct and complete (bootstrap order, data class A, Dexie table, change feed, permissions). Test AO added. |
| 32 | Attach endpoint correct, but devices had no way to download from a private bucket, no uniqueness behind the stated idempotency, no object-key ownership check and no local record shape. |
| 33 | Endpoints existed, but there was no catalogue of setting keys, and `settings.update` could not say whether it meant the organization or a branch. |
| 34 | Storage only: no defaults, combination rule, approval, server flag code or recorded limit. |
| 35 | Covered credit limits only. Customer and supplier payments had no permission code. |
| 36 | Further mismatches remained (login lockout, bootstrap session, push-only devices, operation branch, platform login and others). |

### 6.2 Decisions

| ADR | Status | Problem | Decision and trade-off | Detail |
|---|---|---|---|---|
| 37 | Accepted | ADR-30 gaps | Hardened quarantine: purpose-bound 120 s challenge, signature over the batch digest, per-operation receipts, unique rows, explicit human decision, discarded stays discarded, recovery of a revoked device goes to quarantine. Review adds owner work. | API §9.2, SECURITY §6.1, DEVICE_MANAGEMENT §5 |
| 38 | Accepted | ADR-32 gaps | Images keyed by SHA-256, uploaded after their product, attached idempotently, downloaded through a signed URL into the Cache API. Removal is online only. | API §5.1, SYNC_ENGINE §9.1 |
| 39 | Accepted | ADR-33 gaps | Closed catalogue of typed setting keys; branch value overrides organization value. A new key needs a release. | API §3.1 |
| 40 | Accepted | ADR-34 gaps | Same pure function on device and server; supervisor PIN approval; server flags `DISCOUNT_LIMIT_EXCEEDED` and never rejects the sale. | SECURITY §3.3 |
| 41 | Proposed | ADR-35 gaps | Separate codes for giving credit, managing limits, receiving customer payments, paying suppliers and adjusting balances. Cashiers cannot give credit without approval, which can slow small shops. | SECURITY §3 |
| 42 | Accepted | ADR-36 gaps | Add the missing columns, `bootstrap_sessions`, endpoints and a written DTO mapping rule. | DATABASE_SCHEMA §2, §3, §15; API §1.2 |
| 43 | Proposed | Q11 | Replace `price.change` with `product.price.set_initial`, `product.price.update`, `product.cost.update`, `product.price.wholesale`. A clerk without `set_initial` creates a product that cannot be sold until priced. | SECURITY §3.1 |
| 44 | Proposed | Q10 | Quarantine decisions need `sync.quarantine.decide`, held by the Owner only. A manager may be the person whose work is under review; the cost is waiting for the owner. | SECURITY §6.1 |
| 45 | Proposed | Default discount limits | Owner 100%, Manager 20%, Cashier 5%, others 0%. Too low slows the counter; too high leaks margin. | SECURITY §3.3 |
| 46 | Accepted | Q12 | Separate limits per sync endpoint and fixed batch ceilings. Revisit after Phase 4 load tests. | SYNC_ENGINE §11 |
| 47 | Proposed | Q13 | Dashboard content defined; online for all branches, local branch figures offline. | PRODUCT_REQUIREMENTS §3.10 |
| 48 | Proposed | Phone-only owners could not reset a password: no SMS provider is designed | Owner registration requires email in the MVP. Some shop owners have no email; the alternative is to add a paid SMS service. | API §2 |
| 49 | Accepted | On a one-device plan, a replacement could not register before the old device was replaced | `POST /devices` takes `replacesDeviceId` and swaps atomically. | API §4 |
| 50 | Accepted | Operation payloads were only summarised; opening and adjusted balances had no operation | Field-level payload catalogue; `approvedByMemberId`; `customer.adjustBalance` and `supplier.adjustBalance`. | SYNC_ENGINE §1.2 |
| 51 | Rejected | Sign every operation when it is written | A stolen or compromised browser can sign anything with its own key, so this adds little over the batch signature and complicates the local transaction. Backup files are already authenticated by AES-GCM. | SECURITY §6.1 |

### 6.3 Implementation clarifications (2026-12-29)

Found while building Phase 1. These fill gaps in accepted decisions; none changes an invariant or a stated money rule.

| ADR | Status | Problem | Decision and trade-off | Detail |
|---|---|---|---|---|
| 52 | Accepted (clarifies 07) | §3.1 did not say which way half-unit ties round, what unit a `PERCENT` discount `value` uses, which base an order discount uses, how largest-remainder ties are broken, or how successive partial returns are computed. Device and server could differ by one unit. | Every `roundHalfUp` is half away from zero on `BigInt`. `PERCENT` discount `value` is basis points 0..10000 of the amount it applies to. Line discount first; order discount then applies to the sum of `lineAfter` (`PERCENT`) or at most that sum (`AMOUNT`). Order shares use largest remainder over `lineAfter`, ties to the lower line index. Tax per line on `lineAfter − share`. Returns are cumulative half-up pro rata by quantity; the final return takes the exact remainder; the sale `roundingAmount` is refunded with the final return. More explicit arithmetic, but one implementation shared by both sides. | OFFLINE_ARCHITECTURE §3.1, `packages/domain` |
| 53 | Accepted (working defaults marked) | Writing DTOs and Zod schemas exposed gaps: quantity/cost wire names were only given for a few columns; `sale_returns.reason_code`, `audit.record` details, variant-create fields, `purchase.update` items and the two transfer payloads had no shape. | Naming: every `numeric(14,3)` quantity maps to an integer `…Milli` field (× 1000), including `quantity` → `qtyMilli`, `unit_factor`/`factor` → `…FactorMilli`, `quantity_delta` → `quantityDeltaMilli`, `ordered_quantity` → `orderedQuantityMilli`, `received_quantity` → `receivedQuantityMilli`, `low_stock_threshold` → `lowStockThresholdMilli`; every `numeric(19,4)` cost maps to `…E4` (× 10000), i.e. `unitCostE4`, `averageCostE4`. `bigint` money and costs stay unsuffixed minor units. `transfer.send`/`transfer.receive` have no schema until Phase 11. Working defaults, confirm before the owning phase: `reason_code` is bounded text for now (`VOID` for a full void); `purchase.update` carries the full `items` list as one replaceable field; `audit.record` takes `event` plus a `details` object (no secrets). | `packages/validation/src`, API_SPECIFICATION §1.2 |
| 54 | Accepted (working default marked) | §12.3 gave a single RLS expression, but a transaction-local `set_config` resets the setting to `''` (which fails `::uuid`), platform-operator routes such as the payment queue need cross-tenant rows, and `organizations` and `audit_logs` were not placed in a §15 scope. | Every tenant policy is `USING (current_setting('app.platform', true) = 'on' OR organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)` with the same `WITH CHECK`; `organizations` matches on `id`; `audit_logs` matches on `organization_id`, so rows with `organization_id IS NULL` need `app.platform = 'on'`. Only platform-audience routes set `set_config('app.platform', 'on', true)` inside their transaction. Global tables keep no RLS. The app role `pos_app` is non-owner, `NOBYPASSRLS`, has DML on all tables, and no `UPDATE`/`DELETE` on `audit_logs`; every migration re-grants (`scripts/dev-db-init.sql` creates the dev roles). Missing or empty settings fail closed. Working default to confirm before the platform-admin screens (Phase 12): the `app.platform` flag rather than a third database role. | DATABASE_SCHEMA §12, §15; `apps/api/prisma/migrations/20261229000000_init`, `apps/api/test/migration.test.ts` |
| 55 | Accepted (working defaults marked) | API_SPECIFICATION §2–§4 fixes endpoints and errors but not cookie names, the CSRF header, invitation/reset token delivery, the `GET /settings` body, or `device-challenge` storage for an unknown device. | Refresh cookie `pos_refresh` (`HttpOnly; Secure; SameSite=Strict; Path=/v1/auth`), CSRF double-submit cookie `pos_csrf` compared with header `X-CSRF-Token` on `POST /auth/refresh` plus an Origin allow-list when `WEB_ORIGINS` is set. Password-reset and invitation tokens are hashed at rest, live 60 min and 7 days; in development/test (`EXPOSE_DEV_TOKENS=true`) the creation response carries `devResetToken` / `token` because no mailer exists yet; production returns only `202` / the invitation row. `GET /settings` and `GET /branches/:id/settings` return `{items:[{key,value,version,scope,branchId?}],nextCursor:null}` with effective values (branch, else organization, else default). `device-challenge` stores a nonce only for a known device; unknown ids receive the same random nonce shape and fail at `device-token` with `401 BAD_SIGNATURE`. Device `registeredBy`, `actorMemberId` and `createdBy` carry the acting `organization_members.id`. `bootstrap_status` starts as `PENDING`. | `apps/api/src`, `apps/api/test/phase2-auth.test.ts` |

## 7. Open question resolutions

**Confirm** marks a default the product owner (or a named specialist) must approve. Work proceeds on the default.

| Q | Why it matters | Decision (default) | Trade-off | State | Applied in |
|---|---|---|---|---|---|
| 1 First vertical | Pharmacy needs batch and expiry data in the stock model | General retail; do not sell to pharmacies until batches exist | Delays a segment | Confirm | PROJECT_PLAN §5 |
| 2 Tax and receipt law | Wrong receipts or tax are a legal risk | Configurable rates, off by default | Shops needing tax must set it up | Confirm with a local accountant **before pilot** | API §3.1 |
| 3 Sell below zero | Blocking loses sales when stock data is stale | Allow with warning; setting `sales.allowNegativeStock` | Negative stock to reconcile | Confirm | API §3.1 |
| 4 Cash rounding | Drawer differences | 0 (none); setting `sales.cashRoundingUnit` | Shops without small notes must set it | Confirm | API §3.1 |
| 5 Reference hardware | Performance targets mean nothing without it | Android tablet, 3 GB, Chrome; 58/80 mm printers; wedge scanner | Weaker phones are untested | Confirm and buy in Phase 0 | TESTING_STRATEGY |
| 6 Free versus Solo | Revenue and support load | As proposed: Solo adds profit reports, purchasing, unlimited products | Free users lack purchasing | Confirm before Phase 9 | SUBSCRIPTION §2 |
| 7 Hosting region | Latency and data law | Singapore VPS | Data leaves Myanmar | Confirm with counsel before pilot | DEPLOYMENT §2 |
| 8 Local history | Storage versus offline returns | 180 days; unsynced data kept indefinitely | Older returns need a connection | Confirm | PRODUCT_REQUIREMENTS §4 |
| 9 Cashier credit | Unapproved debt is real money | Needs `customer.credit` or supervisor approval (ADR-41) | Slower counter | Confirm | SECURITY §3 |
| 10 Quarantine approver | Discarding can erase real sales from the books | Owner only (ADR-44) | Delay when owner is away | Confirm | SECURITY §6.1 |
| 11 Initial pricing | Price errors and fraud | Separate permissions (ADR-43); clerks have none by default | A second person prices new goods | Confirm | SECURITY §3.1 |
| 12 Sync rate limit | Throttling delays upload | Per-endpoint limits (ADR-46) | Needs load testing | Decided | SYNC_ENGINE §11 |
| 13 Owner dashboard | Phase 8 cannot be built from a menu label | Defined (ADR-47) | Small first version | Confirm | PRODUCT_REQUIREMENTS §3.10 |
| 14 Owner email (new) | Account recovery | Required (ADR-48) | Excludes owners without email | Confirm before Phase 2 | API §2 |

## 8. Template

```
| NN | Proposed | Decision and reason | Instead of | Consequence | Document and section |
```
