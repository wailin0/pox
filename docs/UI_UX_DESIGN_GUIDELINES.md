# UI/UX Design Guidelines

Tokens and components: DESIGN_SYSTEM.md. Breakpoints: RESPONSIVE_DESIGN.md. Language: I18N_GUIDELINES.md.

## 1. Direction

The product is a shop counter tool. Speed and certainty about money come before decoration. The visual reference is the counter itself: the cart reads like a receipt, amounts line up in a column, and one warm colour marks the act of taking money.

Principles: one primary action per screen; money is large and right-aligned; state is visible in words, not only colour; no motion that delays input; no card wrappers where a divider will do.

## 2. Navigation

| Screen | Desktop rail | Phone bottom bar |
|---|---|---|
| POS | top item | ✓ |
| Sales | ✓ | ✓ |
| Products | ✓ | ✓ |
| Dashboard | ✓ | under More |
| Inventory, Customers, Suppliers, Purchases, Expenses, Cash, Reports, Staff, Settings | grouped: Stock, People, Money, Admin | under More |

Phone bar: POS, Sales, Products, More. Items the member cannot use are hidden. Cashiers land on POS; owners on Dashboard. A top bar always shows branch, member (tap to switch or lock), and the sync indicator.

## 3. POS screen

```
Desktop (≥1024)
┌──┬───────────────────────────────┬──────────────────────┐
│  │ [ Search or scan…           ] │ Customer: Walk-in    │
│N │ All  Drinks  Snacks  Care  ▸  │ Water 1 L     2  1,000│
│a │ ┌─────┐┌─────┐┌─────┐┌─────┐  │ Soap          1  1,200│
│v │ │item ││item ││item ││item │  │ - - - - - - - - - - - │
│  │ │price││price││price││price│  │ Discount           0 │
│  │ └─────┘└─────┘└─────┘└─────┘  │ Total       2,200 Ks │
│  │                               │ [      Pay 2,200    ] │
└──┴───────────────────────────────┴──────────────────────┘
```

Product tile: name (2 lines, Burmese-safe height), price, stock badge when low or out, optional thumbnail. A text-only mode shows more items. The cart is 360–420 px, scrolls its lines, and keeps total and Pay fixed.

### 3.1 Speed rules
- The search field holds focus. Typing anywhere starts a search.
- A scan adds one unit and flashes the line; repeat scans increase quantity. An unknown code opens "Not found" with **Create product** and keeps the code.
- Scanner detection: a burst of keys (under 50 ms apart) ending in Enter. Read physical key codes (`event.code`), so an active Burmese keyboard layout does not corrupt the barcode.
- Out-of-stock items can still be added if the setting allows, with a warning.
- Targets: cash sale of two scanned items in three actions (scan, scan, Pay → Exact).

### 3.2 Keyboard
`F2` search, `F4` customer, `F6` discount, `F8` hold, `F9` pay, `+`/`−` quantity of selected line, `Delete` remove line, `Esc` close. Shown in tooltips.

## 4. Payment

```
Total            2,200 Ks
[Cash] [KBZPay] [WavePay] [Bank] [Card] [Credit]
Received  [ 5,000 ]    Exact · 3,000 · 5,000 · 10,000
Change           2,800 Ks
                         [ Complete sale ]
```

- Split: add a payment line; "Remaining" stays visible; Complete is disabled until it is zero.
- Digital: reference field and checkbox "I have seen the payment on the shop's account". Unchecked shows an amber **Unverified** badge. Never use the word "verified" for a cashier's tick.
- Credit: requires a customer; shows current balance, new balance and limit.
- After completion: change due in the largest text on screen, **Print**, **New sale** (focused). State line: "Saved on this device".

## 5. Returns, records and other screens

- Return: find sale by receipt number or scan → choose quantities (maximum shown) → reason → refund method → confirm with amount in the button ("Refund 1,200 Ks").
- Lists: search, filters, sortable columns on desktop; each row shows a sync badge when not yet sent.
- Forms: labels above fields; only required fields first; validation on blur and submit; never clear input on error.
- Cash close: count entry (with optional denomination counter) **before** showing the expected amount, then the difference.

## 6. States

| State | Rule | Example |
|---|---|---|
| Loading | Local reads: no spinner under 200 ms; skeleton after | |
| Empty | Say what to do | "No products yet. Add your first product." with button |
| Error | What happened, whether data is safe, next step | "Sale not saved. This device is out of storage. Free space, then tap Pay again." |
| Offline | Calm, neutral colour; not an error | "Offline. 12 saved on this device" |
| Online only | Disabled with reason | "Needs internet" |

## 7. Sync indicator

Icon plus text in the top bar, using the states in SYNC_ENGINE.md §10. Tapping opens a panel: last successful sync, waiting count, items needing attention, **Sync now**, **Back up**. No modal interrupts selling for sync problems. Closing cash with unsent work shows a reminder.

## 8. Destructive actions and accessibility

Confirm delete, void, reset and revoke, naming the object and consequence. Use undo for removing cart lines. Meet WCAG 2.2 AA: visible focus, full keyboard use, labelled controls, `aria-live` for totals and scan results, no colour-only meaning, `prefers-reduced-motion` honoured, optional scan and error sounds.

## 9. States driven by business rules

| Situation | What the screen does |
|---|---|
| Missing permission | Hide screens; on an in-flow action show "Needs approval" and a supervisor PIN pad that names the action and amount |
| Discount above limit | Show the limit and the requested value, then approval |
| Over credit limit | Show balance, limit and excess; approval by `customer.credit.manage` |
| Product without price | "No price" tile; cannot be added; holders of `set_initial` see **Set price** |
| Payment status | `Unverified` (amber) or `Confirmed by cashier`, on sales, refunds and customer payments, on screen, receipt and report |
| Sync per record | `Saved on this device`, `Sent`, `Needs attention`, `Sent for owner review` |
| Access removed | Full-screen notice, waiting count, **Back up**; no selling |
| Quarantine review (owner) | List grouped by device and date with amounts; Apply or Discard with reason; confirm the total being discarded |
| Image | Placeholder, local preview "Waiting to upload", or "Upload failed: retry or remove" |
| Validation | Same rules as the server (shared schemas); message beside the field; input is kept |
