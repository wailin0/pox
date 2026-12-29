# Conflict Resolution

## 1. Principles

1. **Facts do not conflict, they accumulate.** Two sales are two sales.
2. **Reality wins over rules.** If money or goods moved, record it and flag the problem.
3. **State is merged field by field** against the value the editor saw. There is no blanket last-write-wins.
4. **Nothing is silently lost.** A refused value is kept in the conflict record.
5. The server decides. Devices converge by pulling.

## 2. Decision flow

```mermaid
flowchart TD
  O["Incoming operation"] --> K{"Seen this opId?"}
  K -->|Yes| D["Return stored result"]
  K -->|No| R{"All references exist?"}
  R -->|No| B["BLOCKED"]
  R -->|Yes| C{"Class"}
  C -->|fact or create| F["Apply"] --> V{"Rule violated?"}
  V -->|Yes| FL["Flag conflict"]
  V -->|No| OK["APPLIED"]
  C -->|state| P{"Actor allowed?"}
  P -->|No| RJ["REJECTED FORBIDDEN"]
  P -->|Yes| M{"baseVersion current?"}
  M -->|Yes| OK
  M -->|No| T["Field merge"] --> TC{"Any field clash?"}
  TC -->|No| OK
  TC -->|Yes| FL2["Keep server value, record conflict"]
```

## 3. Field merge for state operations

```json
{"type":"product.update","payload":{"id":"…","baseVersion":3,
  "base":{"name":"Coke 330ml","isActive":true},
  "changes":{"name":"Coca-Cola 330 ml","isActive":false}}}
```

For each changed field:

| Server value now | Result |
|---|---|
| equals `base` | apply new value |
| equals new value | nothing to do |
| anything else | keep server value; record both |

Using `base` per field means two offline edits in a row by the same device merge correctly even though the second carries a stale `baseVersion`.

## 4. Policy per entity

| Entity | Policy |
|---|---|
| Sale, sale payment | Immutable. Corrections are returns or adjustments. |
| Return, refund | Fact. Over-return is applied and flagged `CRITICAL`. |
| Inventory | Movements are summed. Quantity is never overwritten. |
| Product, variant | Field merge. Server value wins a clash, so the first to sync wins. |
| Price | Merge on `amount`. A clash is shown to a manager, who issues a new `price.set`. Completed sales keep their price. |
| Barcode, SKU duplicates | Both kept, `DUPLICATE_BARCODE` or `DUPLICATE_SKU`. Scanning shows a chooser. |
| Customer, supplier | Field merge for profile fields. Balances come only from ledgers. `note` clash: append both. Same phone created twice: `POSSIBLE_DUPLICATE`, merged manually online (post-MVP). |
| Credit limit | Needs `customer.credit.manage`; server value wins. Exceeding it across devices: flag. |
| Category | Field merge. A parent cycle is refused for that field. |
| Purchase | Field merge while `DRAFT` or `ORDERED`. Once anything is received, only receipts and payments apply. Cancel after receipt: cancel refused, flagged. |
| Expense void | One-way; voiding twice is a no-op. |
| Cash session | Owned by one device. Movements arriving after close are flagged `LATE_CASH_MOVEMENT`; the recorded close figures are not rewritten. |
| Settings | One row per key. Field merge; server wins. Device preferences (printer, language, theme) never sync. |
| Members, roles, permissions | Server only. No device conflicts. |
| Create with a field the actor may not set | Record is created without that field and flagged `ACTOR_NOT_PERMITTED`, keeping the refused value. A refused `creditLimit` is stored as `0` (no credit), not null |
| Discount above the member's or approver's limit | Sale stands; `DISCOUNT_LIMIT_EXCEEDED` `WARNING` |
| Work beyond the plan's limits | Applied; `ENTITLEMENT_EXCEEDED` `INFO` |

## 5. Deletions

- A deletion sets `deleted_at` and emits a `DELETE` change (tombstone).
- **Delete beats update.** An edit arriving for a deleted record is refused and recorded.
- **A fact beats delete.** A sale of a deleted product is accepted. A credit sale to a deleted customer restores the customer and flags it.
- Tombstones older than 90 days are gone from the feed; such devices re-bootstrap.

## 6. Scenarios

| # | Scenario | Outcome |
|---|---|---|
| C1 | Stock 5. Devices A and B each sell 4 offline. | Both sales stand; stock −3; `NEGATIVE_STOCK`; recount or adjust. |
| C2 | A counts stock while B has unsynced sales | The count applies as a difference (`counted − expected`), then late sales apply too, which double counts them. Flag `STOCKTAKE_OVERLAP` when another device's movement has `occurredAt` earlier than the count and arrives later. The UI asks for all devices to sync before counting. |
| C3 | Both edit a product name | First to sync wins; second recorded. |
| C4 | A edits name, B edits price | Both apply. |
| C5 | Both return the same sale line offline | Both refunds recorded (cash left both tills); `OVER_RETURN`. |
| C6 | Credit limit 50,000; two devices each grant 40,000 | Both accepted; `CREDIT_LIMIT_EXCEEDED`. |
| C7 | Cashier deactivated while the device is offline, keeps selling | Sales accepted; `ACTOR_NOT_PERMITTED` `CRITICAL`. |
| C8 | Same cashier changes a price | `REJECTED FORBIDDEN`; device takes the server price on pull. Sales already made keep their price. |
| C9 | Device clock is wrong | Stored as sent with `received_at`; skew over 5 min flags `CLOCK_SKEW`. |
| C10 | Totals do not match server recalculation | Stored as sent; `TOTAL_MISMATCH` `CRITICAL`; investigate as a bug. |
| C11 | Two devices receive the same purchase | Both receipts applied; `OVER_RECEIPT`. |

Permission checks use the server's current grants and the operation's `occurredAt`. Device clocks can be manipulated, so these flags are evidence for review, not proof.

## 7. Conflict records

```json
{"id":"…","type":"FIELD_CLASH","severity":"WARNING","entityType":"product","entityId":"…",
 "opId":"…","deviceId":"…","status":"OPEN",
 "details":{"field":"name","base":"Coke 330ml","server":"Coke Can 330ml","refused":"Coca-Cola 330 ml"}}
```

Severity: `INFO` (merged, for audit), `WARNING` (needs a decision), `CRITICAL` (money or stock risk).

Resolution needs `sync.resolve` and is done online: **keep server**, **apply refused value** (a new versioned update), **adjust** (a normal stock or balance adjustment), or **dismiss** with a note. Resolution never edits historical facts.

Stored resolutions are `KEEP_SERVER`, `APPLY_REFUSED`, `ADJUSTED` or `DISMISSED`, each with a note.

## 8. Reconciling stock and balances

1. Never edit or delete a movement. Quantity is always the sum.
2. `NEGATIVE_STOCK`: sync all devices of the branch, count, post a `STOCKTAKE` adjustment. A missing purchase receipt is entered instead, if that is the cause.
3. `STOCKTAKE_OVERLAP`: the count is suspect. Sync all devices and recount; the new adjustment replaces the effect of the old one by difference.
4. `OVER_RECEIPT`: confirm the goods; post a `CORRECTION` adjustment and `supplier.adjustBalance` if the second receipt was a duplicate entry.
5. Wrong customer balance: `customer.adjustBalance` with a reason.

## 9. Quarantined operations

Quarantine is not a conflict state: nothing is applied until a person decides (SECURITY.md §6.1). `APPLY` runs the normal handler and can then raise the conflicts above. A dependent of a discarded or undecided operation cannot be applied (`409 DEPENDENCY_PENDING`).
