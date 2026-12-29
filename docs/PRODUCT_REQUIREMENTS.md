# Product Requirements

Status labels: **C** confirmed requirement, **P** proposed default (needs confirmation), **F** future. "MVP" marks first-release scope.

## 1. Users

| Persona | Needs | Typical device |
|---|---|---|
| Owner | Sales, profit, stock and staff visibility; control of prices and permissions | Phone, laptop |
| Manager | Purchasing, adjustments, returns, cash reconciliation | Laptop, tablet |
| Cashier | Fast checkout, scanning, receipts, few steps | Tablet or desktop |
| Stock clerk | Receiving, counting, barcodes | Phone, tablet |
| Platform operator | Verify subscription payments, support tenants | Laptop |

Operating conditions: intermittent internet, power cuts, shared devices, mixed Burmese and English, legacy Zawgyi text in existing data, mostly cash with KBZPay and WavePay transfers, informal customer credit.

## 2. Glossary (use these names everywhere)

| Term | Meaning |
|---|---|
| Organization | The tenant. |
| Branch | A physical shop or warehouse of an organization. |
| Member | A user's membership in an organization. |
| Device | One registered installation (a browser profile or desktop app). |
| Product / Variant | A product has one or more variants. Stock and sales always refer to a **variant**. |
| Product unit | A sellable packaging of a variant (piece, box of 12). |
| Fact | An immutable record of something that happened (sale, payment, movement). |
| Master data | Editable records (product, customer, settings). |
| Operation | A sync message describing one business action. |
| Outbox | The local `syncOperations` table. |
| Bootstrap | First full download to a device. |

## 3. Functional requirements

### 3.1 Authentication and onboarding (MVP, online unless noted)
- FR-AUTH-01 Register with email (required, P, ADR-48), optional phone number, and password; create organization, first branch and owner.
- FR-AUTH-02 Invite staff; assign role and branch.
- FR-AUTH-03 Each member who uses a POS device has a 6-digit PIN.
- FR-AUTH-04 Register a device, choose branch, complete bootstrap.
- FR-AUTH-05 **Offline:** unlock with PIN; switch staff; lock after inactivity (default 5 min, P).

### 3.2 POS (MVP, all offline)
- FR-POS-01 Search by name (Burmese or English substring), SKU or barcode; browse categories.
- FR-POS-02 Cart: add, remove, change quantity and unit, hold and resume.
- FR-POS-03 Line and order discounts (amount or percent), limited by permission.
- FR-POS-04 Optional tax, inclusive or exclusive.
- FR-POS-05 Payments: cash with change, KBZPay, WavePay, bank transfer, card (manual record), split, credit.
- FR-POS-06 Every non-cash payment shows a verification status: `UNVERIFIED` or `CASHIER_CONFIRMED` (`GATEWAY_VERIFIED` is F).
- FR-POS-07 Receipt on screen and by browser print (58 mm, 80 mm); reprint from history.
- FR-POS-08 Sales history, returns and refunds, full void (as a full return with reason `VOID`).
- FR-POS-09 Receipt numbers are unique without a server: `{branchCode}-{deviceCode}-{yyMMdd}-{seq}`.

### 3.3 Products (MVP, offline)
- FR-PRD-01 Categories, products, variants, SKU, multiple barcodes, units with conversion factors.
- FR-PRD-02 Cost, retail price, wholesale price; optional branch price.
- FR-PRD-03 Images (cached thumbnails; upload completes when online).
- FR-PRD-04 Active flag, stock-tracking flag, low-stock threshold.
- FR-PRD-05 CSV import (cloud admin, online) (P).

### 3.4 Inventory
- FR-INV-01 (MVP) Current stock, history, adjustments, damage, expiry, stock count, low-stock list, valuation at moving average cost.
- FR-INV-02 (MVP) Receiving from purchases.
- FR-INV-03 (post-MVP) Transfers: send offline at source; receive at destination after the transfer has synced down.

### 3.5 Customers and credit (MVP, offline)
Profiles, contacts, history, balance, credit sales, payments against balance, optional credit limit.

### 3.6 Suppliers and purchasing (MVP, offline)
Supplier profiles, purchase orders, partial receiving, costs, supplier balance and payments.

### 3.7 Expenses and cash (MVP, offline)
Expense categories and records. One open cash session per device: opening float, cash in/out, cash sales and refunds, expected vs counted amount, difference, history.

### 3.8 Reports
| Report | Local (offline) | Cloud |
|---|---|---|
| Daily and monthly sales, product, category, payment method | This branch, within local retention | All branches, all history |
| Inventory, low stock, valuation | Own branch, as of last sync | All branches |
| Profit estimate (revenue − cost snapshot − expenses) | Yes | Yes |
| Customer and supplier balances | As of last sync plus local entries | Authoritative |
| Cash sessions | This device and pulled sessions | All |

Every local report shows "Data as of <last sync time>". Profit is labelled an estimate.

### 3.9 SaaS
Plans, entitlements, device and staff limits, trial, manual payment verification (KBZPay, WavePay, bank transfer), upgrade, downgrade, cancellation. See SUBSCRIPTION_AND_PRICING.md.

### 3.10 Owner dashboard (MVP, P, ADR-47)
Today's sales total and count, by payment method; estimated profit (`report.profit`); low-stock count; customer receivables; unverified digital payments; open cash sessions; devices with unsent work; open conflicts and quarantined operations. Online it covers all branches. Offline on a POS device it shows this branch from local data, labelled "Data as of".

## 4. Data availability

| Class | Data | Rule |
|---|---|---|
| A: always local | Organization, own branch, members, PIN verifiers, permissions, catalog, prices, units, taxes, expense categories, customers and balances, suppliers and balances, own-branch stock, open purchases, open cash session, settings, device info, outbox, checkpoints, conflicts | Required for READY |
| B: local window | Sales, returns, payments, movements, expenses, closed cash sessions, purchase history (180 days, P) | Older data needs a connection |
| C: cached | Product images | A placeholder is acceptable |
| D: online only | Other branches' stock and reports, subscription management, role and staff changes, audit log, device management | UI states "Needs internet" |

## 5. Non-functional requirements

Targets measured on the reference device with 10,000 variants and 50,000 local sales.

| ID | Requirement | Target |
|---|---|---|
| NFR-01 | Cold start offline to PIN screen | ≤ 3 s |
| NFR-02 | Search results after keystroke | ≤ 100 ms p95 |
| NFR-03 | Barcode scan to cart | ≤ 150 ms p95 |
| NFR-04 | Checkout commit | ≤ 300 ms p95, strict durability |
| NFR-05 | No committed sale lost by restart, update, or sync retry | 100% in test suite |
| NFR-06 | Device can work offline | ≥ 30 days of selling; only privileged actions may require a check |
| NFR-07 | Touch targets on POS | ≥ 48×48 px |
| NFR-08 | Accessibility | WCAG 2.2 AA |
| NFR-09 | Cloud API availability | 99.5% monthly (P); selling does not depend on it |
| NFR-10 | Server recovery | RPO ≤ 5 min, RTO ≤ 4 h |

## 6. Offline requirements (testable)

- OFF-01 After bootstrap, every operation in OFFLINE_FEATURE_MATRIX.md marked "Full" works with networking disabled, including after a browser restart.
- OFF-02 No POS action awaits a network request.
- OFF-03 A sale and its operation commit together or not at all.
- OFF-04 Retrying any operation any number of times has one effect.
- OFF-05 The UI always shows whether work is saved locally and whether it has reached the server.
- OFF-06 A device is not reported offline-ready until bootstrap verification passes.

## 7. Out of scope
Accounting ledger and tax filing, payroll, e-commerce storefront, official wallet or bank API integration, restaurant table management, loyalty points.
