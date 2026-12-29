# Offline Architecture

## 1. Principle

The device database is the operational truth for this device's work. The cloud is the meeting point, backup and administration layer. No POS action waits for the network.

```mermaid
flowchart TB
  subgraph Browser
    APP["React app"] -->|"one transaction"| DB
    subgraph DB["IndexedDB: pos-orgId"]
      REF[("Reference data")]
      FACT[("Facts and ledgers")]
      PROJ[("Projections: stock, balances")]
      OUT[("Outbox")]
      CUR[("Checkpoints, conflicts, meta")]
    end
    ENG["Sync engine (single leader tab)"] --> OUT
    ENG --> REF
    ENG --> PROJ
    SW["Service worker"] --> CACHE[("Cache API: shell, fonts, images")]
  end
  ENG <--> API["Cloud API"]
```

## 2. Application availability

- Workbox precaches the whole app shell: HTML, every JS chunk, CSS, Latin and Burmese fonts, icons, the Argon2 WASM module and receipt templates. Nothing comes from a CDN.
- Navigation requests fall back to the cached `index.html`.
- API responses are **not** cached by the service worker. IndexedDB is the only business data cache.
- Updates are downloaded in the background and activated only with an empty cart and user consent.

## 3. Offline checkout

```mermaid
sequenceDiagram
  participant C as Cashier
  participant S as CheckoutService
  participant DB as IndexedDB
  participant E as Sync engine
  C->>S: Pay(cart, payments)
  S->>S: Validate cart, permissions, stock policy
  S->>S: Calculate totals, build sale and payload
  S->>DB: Begin readwrite transaction (strict durability)
  DB->>DB: Take next receipt number and deviceSeq
  DB->>DB: add sale, items, discounts, payments
  DB->>DB: add stock movements, update inventory
  DB->>DB: add customer and cash entries
  DB->>DB: add syncOperations row, close cart
  DB-->>S: Commit
  S-->>C: Sale saved, show receipt
  S-)E: Notify (not awaited)
```

### 3.1 Calculation rules (in `packages/domain`, shared with the server)

1. `lineGross = roundHalfUp(unitPrice × qtyMilli / 1000)` using `BigInt` for the intermediate. `roundHalfUp` means halves go **away from zero** (ADR-52).
2. Line discount, then `lineAfter = lineGross − discount`. A discount is `{kind: 'AMOUNT', value}` in minor units (not more than the amount it applies to) or `{kind: 'PERCENT', value}` in basis points 0..10000; its amount is `roundHalfUp(amount × value / 10000)`.
3. The order discount applies after line discounts. A `PERCENT` order discount is taken on the sum of `lineAfter`; an `AMOUNT` order discount cannot exceed that sum. The order discount is split across lines in proportion to `lineAfter` using the largest remainder method (ties go to the lower line index), so the shares add up exactly and no share exceeds its line's `lineAfter`.
4. Tax per line on the discounted base `lineAfter − orderDiscountShare`. Inclusive: `tax = roundHalfUp(base × r / (10000 + r))`. Exclusive: `tax = roundHalfUp(base × r / 10000)`. A line's `netTotal` is the base when inclusive, otherwise base + tax. `totalBeforeRounding = subtotal − lineDiscountTotal − orderDiscountTotal + taxAdded`, which equals the sum of the line `netTotal` values.
5. Cash rounding applies only to the cash portion: `cashDue = totalBeforeRounding − nonCashPayments − credit`; `roundingAmount = round(cashDue, unit) − cashDue` (nearest multiple of `unit`, halves away from zero; unit 0 or 1 means no rounding); `cashAmount = cashDue + roundingAmount`; `total = totalBeforeRounding + roundingAmount`.
6. `paidTotal + creditAmount = total`, where `paidTotal = nonCashPayments + cashAmount`. Change is `tendered − cashAmount`; `tendered` must be at least `cashAmount`.
7. Returns refund the stored `netTotal` of the line pro rata by quantity using **cumulative half-up**: the refund for one return is `refund(alreadyReturned + returning) − refund(alreadyReturned)`, where `refund(k) = roundHalfUp(netTotal × k / lineQty)` (0 at k = 0; exactly `netTotal` at k = lineQty). This is the largest-remainder split between returned and remaining quantity, with the tie going to the returned part. Any sequence of partial returns sums exactly to the stored `netTotal`, and the final return refunds exactly what remains. The sale's cash rounding amount (signed) is refunded with the final return of the sale.

All intermediate products use `BigInt` and every result must be a safe integer. The reference implementation and its test vectors are `packages/domain/src/money.ts`, `tax.ts`, `quantity.ts` and `sale.ts` (ADR-52).

Example: three lines of 1,000 Ks with a 100 Ks order discount get shares 34, 33, 33.

### 3.2 Implementation rules

- Generate ids, read settings and compute everything **before** opening the transaction. Inside it, await only Dexie calls; any other await can auto-commit the transaction early.
- The sale id is assigned when the cart is created and inserted with `add`, so a double tap fails on the duplicate key and is reported as "already saved".
- Counters (`nextDeviceSeq`, receipt sequence) are read and written inside the transaction, so two tabs cannot take the same number.
- If the transaction throws (for example `QuotaExceededError`), nothing is written. The cart stays, and the screen says **"Sale NOT saved"**. No receipt is printed.
- Printing happens after commit. A print failure does not affect the sale.
- Strict durability asks the browser to flush to disk, which matters during power cuts. It is a request, not a guarantee against hardware failure.

The same pattern (validate, compute, one transaction with outbox row) applies to **every** write in the app.

### 3.3 Digital payments offline

A KBZPay or WavePay payment typed in by a cashier is only a record. Default status is `CASHIER_CONFIRMED` when the cashier ticks "I have seen the payment", otherwise `UNVERIFIED`. The receipt and reports show the difference. Nothing in the MVP contacts a wallet or bank.

## 4. Device bootstrap

```mermaid
sequenceDiagram
  participant U as Owner or manager
  participant D as Device
  participant A as API
  U->>D: Sign in with device.manage (online)
  D->>D: Generate installationId and key pair
  D->>A: Register device with branch and public key
  A-->>D: deviceId, deviceCode, syncEpoch
  D->>D: Request persistent storage, check free space
  D->>A: Start bootstrap
  A-->>D: snapshotCursor and manifest
  loop each entity type, paged and resumable
    D->>A: Get page
    D->>D: Write page and progress in one transaction
  end
  D->>A: Pull from snapshotCursor until current
  D->>D: Verify integrity
  D->>A: Report READY
  U->>D: Staff unlock with PIN
```

The web session used for registration is logged out when registration ends, so no user refresh token stays on a POS device.

1. `snapshotCursor` is recorded **before** the first page. Changes made during the download are replayed by the catch-up pull; upserts by version make the replay safe.
2. Order: organization, branches, settings, roles, members, units, taxes, categories, products, expense categories, customers, suppliers, inventory, open purchases, open cash session, history (180 days), conflicts.
3. Verification: every page applied; counts per type at least match the manifest minus later tombstones; every variant has a product; every price has a variant and unit; every active member has a PIN verifier; a test read and write succeeds; the app shell is fully precached (`navigator.serviceWorker.ready`).
4. `meta.bootstrapState` moves `NOT_STARTED → IN_PROGRESS → VERIFYING → READY`. The POS is reachable only in `READY`. An interrupted bootstrap resumes from the saved page token.

## 5. Offline authentication and authorization

Three different things:

| Concept | Question | Offline source |
|---|---|---|
| Authentication | Who is at the register? | PIN checked against the cached Argon2id verifier |
| Authorization | What may they do? | Cached permission codes on the member |
| Device authorization | May this device sync? | Device key; only the server can decide |

```mermaid
flowchart TD
  A["Enter PIN"] --> B{"Locked out?"}
  B -->|Yes| L["Wait"]
  B -->|No| C{"Verifier matches?"}
  C -->|No| F["Count failure, increase delay"] --> A
  C -->|Yes| D{"Member active in cache?"}
  D -->|No| X["Refuse"]
  D -->|Yes| E["Session starts with cached permissions"]
```

- Passwords are never cached. PIN changes and new staff require a connection (MVP).
- Delay after 5 failures: 30 s, doubling to 15 min. The failure count and lock time are persisted, so a restart does not reset them.
- **Freshness policy (P, configurable).** 14 days without a successful sync: warning. 30 days: privileged actions (refund, price change, stock adjustment, discount above limit) require a connection. **Selling, receiving payment and closing cash are never blocked.**
- **Clock rollback:** the app stores the latest time it has seen. If the clock is more than 24 hours behind it, warn, record an audit event and treat freshness from the high-water mark.

## 6. Browser and PWA limitations

| Limitation | Mitigation | Residual risk |
|---|---|---|
| Storage quota | `navigator.storage.estimate()`; warn at 70%, urgent at 85%; prune only synced history and images | A full device cannot sell |
| Eviction by browser | `navigator.storage.persist()`; install as PWA | The request can be refused |
| Safari's eviction of unused site data | Require installation to the home screen on iOS; show a warning otherwise | Verify on target iOS versions |
| User clears data or deletes the profile | Frequent sync; pending count always visible; backup export | **Unsynced data is lost** |
| Database corruption | Startup check, recovery mode | Unreadable records may be lost |
| Device lost or broken | Sync; replacement flow | Unsynced data is lost |
| Background Sync is not available in all browsers and never guaranteed | Sync while the app is open (SYNC_ENGINE.md §3) | A closed app may not sync |
| Printing | Browser print dialog; no confirmation of success | Extra taps; reprint available |
| Hardware access | Keyboard-wedge scanners work; USB and Bluetooth vary by browser | Desktop app later |
| Offline revocation and subscription changes | Apply at next contact | Delay is unbounded |
| Separate databases per device | Sync and conflict rules | Devices can disagree for a time |
| Cloud backup needs a connection | Export to file | — |

A browser PWA **cannot** promise that local data is never lost. Tauri 2 (future) adds a real filesystem, SQLite, scheduled local backups, native printers and serial or USB devices.

## 7. Recovery

1. **Prevention:** persistent storage, sync early and often, heartbeat reports `pendingCount` so the owner sees devices at risk.
2. **Backup export:** Settings → Backup writes a passphrase-encrypted file (AES-GCM, key from PBKDF2) with the unsynced operations, the records they created and pending image blobs. Header: format version, `organizationId`, `deviceId`, `deviceCode`, KDF salt and iterations, IV; the body is AES-GCM encrypted. Passphrase at least 10 characters. Export needs an owner or manager PIN. The app prompts after 24 hours of failed sync.
3. **Restore:** an owner signs in on a new installation, imports the file and uploads it to `POST /v1/sync/recovery`. Operations keep their original `opId`, `deviceId` and `deviceSeq`, so anything already synced is ignored. Work from a revoked device goes to quarantine instead (ADR-37).
4. **Corruption:** on a failed startup check, stop writes, export every readable outbox row and fact, then rebuild by bootstrap. Never delete the old database until the export is confirmed.
5. **Reset:** the in-app "Reset device" refuses while operations are unsynced, unless they have been exported and an owner confirms by typing the pending count.
6. **Storage already cleared:** nothing local can be recovered without a backup file. The app starts at registration; the owner uses `replacesDeviceId`, and the old device's last heartbeat shows how much was pending. Printed receipts are then the only record.

## 8. How long a device can stay offline

| Time offline | Effect |
|---|---|
| Any | Selling, receiving payment and closing cash keep working |
| 14 days (setting) | Warning |
| 30 days (setting) | Privileged actions need a connection |
| Entitlement `validUntil` passed | Banner; premium additions pause |
| Over 90 days | On reconnect: push first, then `410 CURSOR_EXPIRED` and re-bootstrap |
| Over 180 days | Unsynced data is still kept; only synced history is pruned |

Queued payload versions stay acceptable to the server indefinitely (DATABASE_SCHEMA §13). Storage space, not time, is the practical limit.
