# Testing Strategy

## 1. Layers

| Layer | Tool | Covers |
|---|---|---|
| Domain unit | Vitest, fast-check | money, tax, allocation, rounding, permissions, merge |
| Local database | Vitest with `fake-indexeddb`; browser mode for real IndexedDB | transactions, migrations |
| Components | React Testing Library | interaction, states, Burmese text |
| API integration | Vitest + real PostgreSQL (Testcontainers) | endpoints, RLS, tenant isolation, idempotency |
| Sync simulation | Vitest: N real client engines, real API, fault-injecting transport | convergence |
| End to end | Playwright on the production build with service worker | offline scenarios |
| Manual device | reference tablet, phones, iOS, printers, scanners | hardware, storage behaviour |

Offline tests use `context.setOffline(true)` **and** a proxy that can drop requests or responses. Mocked API responses do not count. Confirm in Phase 0 that the chosen browser automation blocks service worker requests when offline; the proxy covers it if not.

## 2. Invariants (asserted after every sync test)

1. Every committed local sale exists exactly once on the server.
2. Stock equals the sum of movements, on server and devices.
3. Customer and supplier balances equal their ledgers.
4. Cash expected equals the sum of session movements.
5. After quiescence, all devices of a branch hold identical synced data.
6. No outbox row is deleted before acknowledgement.
7. No row is visible across organizations.

## 3. Property and fault tests

Generate random operation sequences on 2–5 devices with random disconnects, duplicated requests, lost responses, restarts and reordering between devices. Assert section 2. Money: `parts sum to total`, `returning everything refunds exactly`, no unsafe integers. Failing seeds are saved as regression tests.

Crash points to inject: before commit, after commit, after send, after server commit before response, between result apply and pull, between pull page and checkpoint.

## 4. Acceptance scenarios

| ID | Scenario | Steps | Expected |
|---|---|---|---|
| A | Online registration | register, create branch | owner, org, branch exist |
| B | Bootstrap | register device; interrupt once | resumes; `READY` only after verification |
| C | Disconnect | go offline | POS works; status Offline |
| D | Restart offline | close browser, reopen | app loads from cache |
| E | Offline login | correct and wrong PIN | unlock; lockout after 5 |
| F | Search offline | name (Burmese, Zawgyi input), SKU, barcode | correct items within targets |
| G | Product create and edit | create, edit, sell | persisted; queued in order |
| H | Multiple sales | 20 sales, all payment kinds | unique receipt numbers; stock correct |
| I | Receipts | show and print | correct totals, verification status |
| J | History | list, reprint | identical reprint |
| K | Inventory | adjust, damage, count | ledger matches |
| L | Customers | create, edit | persisted |
| M | Credit sale | sell on credit | balance rises |
| N | Customer payment | pay part | balance falls; cash movement |
| O | Purchase | create, receive partly | stock, supplier balance |
| P | Expense | record cash expense | expected cash falls |
| Q | Cash session | open, trade, close | difference correct |
| R | Local reports | view | match fixtures; "as of" shown |
| S | Reconnect | go online | sync starts by itself |
| T | Sync all | drain queue | zero pending; server matches |
| U | No duplicates | lose response after commit; retry 10 times | one record each |
| V | Disconnect mid-sync | cut during batch of 100 | partial applied, rest kept |
| W | Safe retry | reconnect | completes; invariants hold |
| X | Two devices, inventory | both sell the same item | movements summed; negative flagged |
| Y | Product conflict | edit same and different fields | merge and conflict record |
| Z | Restart while pending | kill during `IN_FLIGHT` | resent; exactly once |
| AA | Server errors | 500, timeout, poison operation | backoff; queue not permanently blocked |
| AB | Expired token | let device token expire | renewed; no user interruption |
| AC | Revocation | revoke while offline | works offline; on contact quarantines and locks |
| AD | Quota | force `QuotaExceededError` at checkout | "Sale NOT saved"; no partial rows |
| AE | Corruption | damage a store | recovery mode; export; rebuild |
| AF | Subscription expiry offline | advance clock past `validUntil` | selling continues; banner |
| AG | Migration with pending work | upgrade with 50 unsynced; also force upgrade failure | all preserved; failure leaves old version |
| AH | Double tap | press Complete twice | one sale |
| AI | Server restore | restore older backup, new epoch | devices resubmit; no loss within 30 days |
| AJ | Pull overlap | stock example in SYNC_ENGINE.md §7 | no double count |
| AK | Two tabs | sell in both, sync | one sync runner; unique numbers |
| AL | Power loss | cut power on the reference device after "Saved" | record present (manual, repeated) |
| AM | Concurrent commits | many devices push while another pulls | no change skipped |
| AN | Recovery import | import a backup containing synced and unsynced work | only missing work applied |

| AO | Expense categories | create categories, bootstrap a new device, record offline | existing categories available |
| AP | Quarantine security | replay, expired and wrong-purpose nonce; altered body; wrong key; active device; duplicate upload | all refused or idempotent; nothing applied |
| AQ | Quarantine review | manager tries to decide; owner applies a batch, discards one; restore | 403; applied in order; dependency blocked; discard stays |
| AR | Product image | add offline, kill app, sync, drop attach response; second device; fail upload | one image; visible on second device; selling unaffected |
| AS | Price permissions | each role: create, first price, change, wholesale, cost; concurrent first price | matches SECURITY §3.1 on device and server |
| AT | Discount limit | at, above, with approval, changed limit before sync | same result on both sides; flag, never rejection |
| AU | Credit and payment permissions | cashier credit, over-limit, customer with limit by cashier | approval required; refused limit stored as 0 and flagged |
| AV | Replace on one-device plan | clear storage, register with `replacesDeviceId` | succeeds; old device cannot sync normally |
| AW | Money writes | payments, cash in/out, void, offline with lost responses | exactly once; ledgers and cash match |
| AX | Balance adjustment | opening balance offline | balance equals ledger |
| AY | Settings, taxes, units | each endpoint, two tenants, unknown key, stale version | contracts hold; isolated |
| AZ | Downgrade and pause | downgrade with pending work on an excess device | work uploads; pull pauses as specified |

## 5. CI gates

Per pull request: type check, lint (including component-to-Dexie import ban), unit, local database, API integration, migration tests from **every released Dexie version**, sync simulation with fixed seeds, core E2E. Nightly: long random simulation, performance with 10,000 variants and 50,000 sales.

Targets: domain and sync-engine branch coverage ≥ 90%; no coverage target substitutes for scenarios A–AZ.

## 6. Release criteria

All scenarios A–AZ pass; zero open data-loss or duplication defects; NFR targets met on the reference device; two-tenant isolation suite passes; restore drill completed; pilot in at least 3 shops for 2 weeks with daily reconciliation.
