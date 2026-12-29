# Offline Feature Matrix

`F01`–`F41` follow the 41 required offline operations in order. A row is offline-supported only if its data is local, its logic runs locally, it commits locally, it survives restart, its sync and conflict behaviour are defined and it has an acceptance test.

**Availability:** Full = no network needed. Partial = limited as stated. All "Full" writes use one IndexedDB transaction with an outbox row (`Tx`). Read-only features have no transaction or sync of their own. Every acceptance test starts **offline after bootstrap** and, for writes, ends with "restart, verify, reconnect, verify exactly one server record".

**Common to every `Tx` row:** persistent storage is IndexedDB; retry follows SYNC_ENGINE §4 (unchanged `opId`, unlimited attempts); recovery follows OFFLINE_ARCHITECTURE §7; permissions follow SECURITY §3.2.

## A. Data and local behaviour

| ID | Feature | Availability | Required local data | Local logic | Local transaction |
|---|---|---|---|---|---|
| F01 | Open POS | Full | app shell, meta | ready-state check | — |
| F02 | PIN authentication | Full after bootstrap | members | Argon2id verify, lockout | audit event only |
| F03 | Switch staff | Full | members | lock, unlock | audit event only |
| F04 | Search products | Full | catalog, inventory | in-memory index | — |
| F05 | Search by name | Full | products | normalized substring | — |
| F06 | Search by SKU | Full | productVariants | exact, prefix | — |
| F07 | Search by barcode | Full | productBarcodes | exact; chooser if several | — |
| F08 | Browse categories | Full | productCategories | tree | — |
| F09 | Product details | Partial: image may be missing | catalog | price resolution | — |
| F10 | Create product | Full | catalog, permission | validation | Tx |
| F11 | Edit product | Full | catalog | patch with base values | Tx |
| F12 | Manage categories | Full | categories | cycle check | Tx |
| F13 | Manage variants | Full | catalog | at least one variant | Tx |
| F14 | Update prices | Full | productPrices | permission, non-negative | Tx |
| F15 | Adjust inventory | Full | inventory | delta or count | Tx |
| F16 | Stock transfer (post-MVP) | Partial: send offline; receive only after it synced down | branches, inventory, transfers | status rules | Tx |
| F17 | Create customer | Full | customers | validation | Tx |
| F18 | Edit customer | Full | customers | patch with base values | Tx |
| F19 | Customer history | Partial: local window | sales, ledger | query | — |
| F20 | Create sale | Full | catalog, settings | totals, stock policy | Tx |
| F21 | Cart add, remove | Full | carts | recalculation | carts only |
| F22 | Discounts | Full | permissions, settings | limits, allocation | part of F20 |
| F23 | Tax | Full | taxRates | inclusive or exclusive | part of F20 |
| F24 | Cash payment | Full | cash session | change, rounding | part of F20 |
| F25 | Manual digital payment | Full, unverified by any provider | settings | verification status | part of F20 |
| F26 | Split payment | Full | — | sum equals total | part of F20 |
| F27 | Credit sale | Full | customer, permission | limit against local balance | Tx |
| F28 | Generate receipt | Full | sale snapshot | render | — |
| F29 | Print receipt | Partial: depends on browser and printer | template, fonts | browser print | — |
| F30 | Previous sales | Partial: local window | sales | query | — |
| F31 | Returns | Partial: sales held on the device | sale, items, earlier returns | returnable quantity | Tx |
| F32 | Refunds | Partial: as F31 | cash session | refund proration | part of F31 |
| F33 | Manage suppliers | Full | suppliers | validation | Tx |
| F34 | Create purchase | Full | suppliers, catalog | totals | Tx |
| F35 | Receive inventory | Full | purchases on device | remaining quantity, average cost | Tx |
| F36 | Record expense | Full | categories, session | validation | Tx |
| F37 | Open cash session | Full | cashSessions | one open per device | Tx |
| F38 | Close cash session | Full | cashMovements | expected and difference | Tx |
| F39 | Local reports | Partial: this branch, local window, as of last sync | all local facts | aggregation | — |
| F40 | Transaction history | Partial: local window | facts | query | — |
| F41 | Use after restart | Full unless storage was cleared | everything | recovery of carts and outbox | — |

## B. Sync, conflicts, limits and tests

| ID | Operation | Conflict behaviour | Known limitation | Acceptance test |
|---|---|---|---|---|
| F01 | — | — | First use needs bootstrap | Cold start in airplane mode reaches PIN screen in 3 s |
| F02 | `audit.record` | — | Revocation is delayed | Correct PIN opens; 5 wrong PINs lock |
| F03 | `audit.record` | — | New staff need sync | Switch user; next sale records the new member |
| F04 | — | — | — | 10,000 variants: result within 100 ms |
| F05 | — | — | Zawgyi must be converted | Burmese substring and Zawgyi input find the item |
| F06 | — | — | — | SKU finds variant |
| F07 | — | Duplicate barcode chooser | Camera scanning varies | Scan adds correct unit, with Burmese keyboard active |
| F08 | — | — | — | Category filters grid |
| F09 | — | — | Images not guaranteed | Details show with placeholder |
| F10 | `product.create` | Duplicate SKU or barcode flagged | Image uploads later | Create, sell it, sync in order |
| F11 | `product.update` | Field merge | — | Two devices edit different fields; both survive |
| F12 | `category.*` | Field merge; delete wins | — | Rename and move offline |
| F13 | `variant.*` | Field merge | — | Add variant and sell it |
| F14 | `price.set` | Clash shown to manager | Other devices stale until sync | New price used now; old sales unchanged |
| F15 | `inventory.adjust` | Deltas add; stocktake overlap flag | Count needs devices synced | Ledger sum equals stock |
| F16 | `transfer.send`, `transfer.receive` | Double receive flagged | Two connections needed | Send A, sync, receive B |
| F17 | `customer.create` | Possible duplicate | — | Create then credit sale |
| F18 | `customer.update` | Field merge | — | Concurrent phone edit recorded |
| F19 | — | — | Older history online | History lists offline sale |
| F20 | `sale.complete` | Never rejected for rules | Stock may be stale | Checkout offline; kill app after commit; one sale |
| F21 | — | — | Carts are not shared | Held cart survives restart |
| F22 | with sale | Over-limit flagged | — | Allocation sums exactly |
| F23 | with sale | Old rate stands | Rate changes arrive on sync | Inclusive and exclusive vectors |
| F24 | with sale | — | Drawer not controlled | Change and rounding correct |
| F25 | with sale | — | **No verification** | Receipt shows status |
| F26 | with sale | — | — | Parts equal total |
| F27 | `sale.complete` | Limit flag | Balance may be stale | Balance rises once after sync |
| F28 | — | — | — | Reprint identical after settings change |
| F29 | — | — | No print confirmation | 58 mm and 80 mm Burmese output legible |
| F30 | — | — | Retention window | List shows sync state per sale |
| F31 | `sale.return` | `OVER_RETURN` | Other branch sales need sync | Cannot exceed local returnable quantity |
| F32 | with return | As F31 | Wallet refunds are manual | Full return refunds exact amount paid |
| F33 | `supplier.*` | Field merge | — | Create and edit |
| F34 | `purchase.create` | Field merge in draft | — | Draft survives restart |
| F35 | `purchase.receive` | `OVER_RECEIPT` | Cost is provisional until server order | Partial then full receipt |
| F36 | `expense.record` | Append only | — | Reduces expected cash |
| F37 | `cashSession.open` | Per device | — | Second open refused |
| F38 | `cashSession.close` | Late movements flagged | — | Difference equals hand calculation |
| F39 | — | — | Not organization-wide; profit is an estimate | Totals match fixtures; "as of" shown |
| F40 | — | — | Retention window | All offline facts listed |
| F41 | outbox resumes | — | Cleared storage loses unsynced data | Restart and update with 100 pending; none lost |

## C. Supplementary offline writes

Writes required by the design that the 41 numbered features do not name. All are `Full`, use `Tx`, and share the common rules above.

| ID | Feature | Local data | Local logic | Operation | Conflict behaviour | Acceptance test |
|---|---|---|---|---|---|---|
| S01 | Customer payment | customer, open session | amount > 0, permission, new balance | `customer.recordPayment` | Append only | N, AW |
| S02 | Supplier and purchase payment | supplier, purchase | amount > 0, permission | `supplier.recordPayment`, `purchase.recordPayment` | Append only | AW |
| S03 | Cash in or out | open session | amount, note | `cashMovement.record` | `LATE_CASH_MOVEMENT` | AW |
| S04 | Void expense | expense, session | once only | `expense.void` | Second void is a no-op | AW |
| S05 | Opening or corrected balance | customer or supplier | reason required | `*.adjustBalance` | Append only | AX |
| S06 | Expense categories | expenseCategories | name required | `expenseCategory.*` | Field merge | AO |
| S07 | Barcodes | productBarcodes | non-empty | `barcode.add`, `barcode.remove` | Duplicate flagged | G |
| S08 | Settings | settings | key catalogue | `settings.update` | Server wins | AY |
| S09 | Product image add | pendingUploads | size and type | none (upload, SYNC_ENGINE §9.1) | Idempotent by hash | AR |

Image removal is online only.

## D. Online only

Registration, device registration and revocation, first bootstrap, staff invitations, PIN and password changes, role changes, subscription and payment submission, cross-branch stock and reports, older history, conflict resolution, recovery upload, device restore, quarantine decisions, image removal. The UI disables these with "Needs internet".
