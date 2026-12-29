# Security Architecture

## 1. Trust model

The server trusts an authenticated **device**. It cannot verify which person typed a PIN offline, so `actorMemberId` is the device's claim. A person with control of the browser (developer tools) can read local data and forge local actions. Server validation, flags, audit and reconciliation limit the damage; they do not make an untrusted device trustworthy.

## 2. Credentials and sessions

| Item | Design |
|---|---|
| Passwords | Argon2id (start at 19 MiB, 2 iterations, 1 lane; tune on the server); ≥ 10 characters; breached-password check |
| Web sessions | 15 min JWT access token in memory; rotating refresh token in an `HttpOnly; Secure; SameSite=Strict` cookie; reuse revokes the family |
| Device sessions | Signed, purpose-bound challenge (API §9.2) → 15 min device JWT with `org`, `branch`, `device` claims |
| JWT signing | Asymmetric (ES256), `kid` rotation |
| PIN | 6 digits; Argon2id verifier with per-member salt, computed by the server and cached on devices |
| Platform operators | Password and TOTP; separate audience |

**A 6-digit PIN can be brute-forced by anyone who copies the device database.** The PIN gives accountability at the counter, not protection against device theft. Do not reuse bank or wallet PINs; the UI says so. Staff verifiers are only sent to devices of branches they work in.

Authentication, authorization and cached permissions are defined in OFFLINE_ARCHITECTURE.md §5. Lock after inactivity; a PIN session ends at cash session close or app restart.

## 3. Permissions

| Code | Owner | Manager | Cashier | Stock clerk |
|---|---|---|---|---|
| `sale.create`, `cash.session` | ✓ | ✓ | ✓ | |
| `sale.discount` (within role limit) | ✓ | ✓ | ✓ | |
| `sale.return`, `sale.refund` | ✓ | ✓ | | |
| `customer.manage` | ✓ | ✓ | ✓ | |
| `customer.credit` (sell on credit within the limit) | ✓ | ✓ | | |
| `customer.credit.manage` (set limits, approve over-limit) | ✓ | ✓ | | |
| `customer.payment.receive` | ✓ | ✓ | ✓ | |
| `supplier.payment.record` (includes purchase payments) | ✓ | ✓ | | |
| `ledger.adjust` (opening and corrected balances) | ✓ | ✓ | | |
| `product.manage` | ✓ | ✓ | | ✓ |
| `product.price.set_initial`, `product.price.update` | ✓ | ✓ | | |
| `product.cost.update`, `product.price.wholesale` | ✓ | ✓ | | |
| `inventory.adjust`, `inventory.transfer` | ✓ | ✓ | | ✓ |
| `purchase.manage`, `supplier.manage` | ✓ | ✓ | | ✓ |
| `expense.manage`, `cash.movement` | ✓ | ✓ | | |
| `report.view` | ✓ | ✓ | | |
| `report.profit` | ✓ | | | |
| `sync.resolve` | ✓ | ✓ | | |
| `sync.quarantine.decide` | ✓ | | | |
| `staff.manage`, `device.manage`, `settings.manage`, `audit.view` | ✓ | | | |
| `role.manage`, `subscription.manage` | ✓ | | | |

Defaults for credit, payment, price and quarantine codes are proposed (ADR-41, 43, 44) and need owner confirmation. System roles are read only: to grant one extra code, create a custom role and give the member both.

Checks run in the local service (user experience), and again on the server (enforcement). Branch scope comes from `user_roles.branch_id`.

### 3.1 Price and cost rules (ADR-43)

| Action | Permission |
|---|---|
| First `RETAIL` price of a variant unit | `product.price.set_initial` |
| Change an existing retail price, or add a branch price that overrides one | `product.price.update` |
| Set or change a `WHOLESALE` price | `product.price.wholesale` |
| Change `standardCost` after creation | `product.cost.update` |
| Create a product (with or without cost) | `product.manage`; prices also need the codes above |

"Existing" is judged against the server's row when the operation is applied. A variant unit without a retail price cannot be sold; the POS shows "No price". The POS has no price override at checkout.

### 3.2 How permissions are checked

1. **Device:** the service checks the cached codes of the actor. If they are missing, a second member may enter a PIN; the payload records `approvedByMemberId`.
2. **Server:** tenant and branch from the device token; actor and approver must be members assigned to that branch; codes come from **current** grants.
3. **Outcome on failure:** facts are applied and flagged `ACTOR_NOT_PERMITTED`; creates are applied without the privileged field (CONFLICT_RESOLUTION §4); state updates and deletes are `REJECTED FORBIDDEN`. REST calls return `403`.

| Operation | Code |
|---|---|
| `sale.complete` | `sale.create`; plus `sale.discount`, and `customer.credit` when `creditAmount > 0` (`.manage` above the limit) |
| `sale.return` | `sale.return`, `sale.refund` |
| `customer.create/update/delete` | `customer.manage`; `creditLimit` also `customer.credit.manage` |
| `customer.recordPayment` | `customer.payment.receive` |
| `supplier.create/update/delete` | `supplier.manage` |
| `supplier.recordPayment`, `purchase.recordPayment` | `supplier.payment.record` |
| `customer.adjustBalance`, `supplier.adjustBalance` | `ledger.adjust` |
| `category.*`, `product.*`, `variant.*`, `barcode.*` | `product.manage` (+ §3.1) |
| `price.set` | §3.1 |
| `inventory.adjust`; `transfer.*` | `inventory.adjust`; `inventory.transfer` |
| `purchase.create/update/cancel/receive` | `purchase.manage` |
| `expense.record/void`, `expenseCategory.*` | `expense.manage` |
| `cashSession.*`; `cashMovement.record` | `cash.session`; `cash.movement` |
| `settings.update` | `settings.manage` |
| `audit.record` | any active member |

### 3.3 Discount limits (ADR-40, ADR-45)

A member's limit `L` is the highest among their roles for the branch; a role without a setting has 0. Defaults: Owner 10000, Manager 2000, Cashier 500, others 0 basis points.

A sale is within limit when every line discount ≤ `floor(lineGross × L / 10000)` **and** all discounts together ≤ `floor(subtotal × L / 10000)`. One function in `packages/domain` runs on device and server. Above the limit, the device requires a PIN from a member whose limit covers it and records `approvedBy` and `limit_bp`. The server rechecks with current settings and flags `DISCOUNT_LIMIT_EXCEEDED` (details keep both limits, since a setting may have changed). After the offline restriction period, over-limit approval needs a connection (OFFLINE_ARCHITECTURE §5).

## 4. Server protections

| Threat | Control |
|---|---|
| Cross-tenant access | Tenant from token, composite foreign keys, RLS, automated two-tenant tests for every endpoint |
| SQL injection | Prisma parameterization; raw SQL only with bound parameters; no `$queryRawUnsafe` (lint rule) |
| Invalid input | Zod at every boundary; unknown fields rejected; size limits |
| XSS | React escaping; no `dangerouslySetInnerHTML`; receipt fields are escaped; CSP |
| CSRF | Bearer tokens for API calls; refresh endpoint needs SameSite cookie plus custom header and Origin check |
| Brute force | Rate limits per IP, account and device (login 5/min; device and sync endpoints per SYNC_ENGINE §11); progressive lock |
| Upload abuse | Pre-signed URL with type and size limits; re-encode images; private bucket |
| CSV injection | Prefix `= + - @` cells on export |
| Dependency risk | Lockfile, automated audit in CI, few dependencies, no runtime CDN scripts |

Headers: HSTS; `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'` plus explicit `connect-src` and `img-src` for API and storage; `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`.

Secrets: environment injection from a root-only file or secret manager, never in the repository or client bundle; secret scanning in CI; documented rotation.

## 5. Local data protection

- IndexedDB is **not encrypted** by the application in the MVP. A key stored beside the data would add little. Rely on OS login, screen lock and disk encryption.
- Store the minimum: no password hashes, no other branches' staff verifiers, no platform secrets, no card numbers.
- Backup exports are encrypted with a passphrase (PBKDF2-SHA-256 at 600,000 iterations or more, AES-256-GCM).
- Logout or lock does not erase business data.

## 6. Offline revocation limits

A removed employee or revoked device keeps cached access until the device connects. **Data cached on a disconnected device cannot be remotely erased.** Mitigations: freshness policy, prompt sync, deactivate the member (applies at next contact), flags on later operations, physical control of hardware.

### 6.1 Quarantined synchronization (ADR-37, ADR-44)

A revoked device never regains a token. Its only remaining ability is to hand over unsent work to a holding table.

| Concern | Control |
|---|---|
| Identity | Stored public key of that `deviceId` |
| Integrity | Signature over the digest of the whole batch |
| Replay | Single-use, purpose-bound, 120 s nonce; unique `(organization, device, opId)` |
| Abuse | Rate and size limits, backlog cap (SYNC_ENGINE §11); uniform challenge answers |
| Authority | A signature proves possession of the key, **not** who used it. Nothing is applied automatically |
| Review | `sync.quarantine.decide` (Owner). `APPLY` or `DISCARD` per operation or batch, reason required to discard, all audited. Discarded rows are kept |

Per-operation signatures were rejected (ADR-51).

## 7. Audit, privacy, backups

- Audit: logins, failures, staff and role changes, device actions, price changes, refunds, adjustments, conflict resolutions, subscription decisions, operator access to a tenant. Append-only; the application role has no `UPDATE` or `DELETE` on `audit_logs`.
- Logs never contain passwords, PINs, tokens, full payloads or customer contact details. Payment references are masked.
- Customer data: collect only what is needed; export and erasure on request (erasure anonymizes and keeps financial records). Confirm legal duties with Myanmar counsel.
- Server backups are encrypted before leaving the host, with keys kept elsewhere.

## 8. Incident basics

Revoke device or sessions → rotate keys → review audit and operations → restore if needed (SYNC_ENGINE.md §8.1) → inform affected tenants.
