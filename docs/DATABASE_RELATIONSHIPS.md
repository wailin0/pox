# Database Relationships

Columns are defined in DATABASE_SCHEMA.md.

## 1. Domain overview

```mermaid
erDiagram
  organizations ||--o{ branches : has
  organizations ||--o{ organization_members : employs
  users ||--o{ organization_members : "joins as"
  organization_members ||--o{ user_roles : granted
  roles ||--o{ user_roles : "used in"
  roles ||--o{ role_permissions : contains
  permissions ||--o{ role_permissions : "listed in"
  branches ||--o{ devices : hosts
  devices ||--|| device_sync_states : reports
  devices ||--o{ sync_operations : sends
  devices ||--o{ quarantined_operations : "holds for review"
  devices ||--o{ bootstrap_sessions : downloads
  devices ||--o{ device_challenges : signs
  branches ||--o{ branch_settings : overrides
  organizations ||--o{ organization_settings : configures
  organizations ||--|| organization_sync_heads : sequences
  organizations ||--o{ change_log : publishes
  organizations ||--|| subscriptions : holds
  subscription_plans ||--o{ subscriptions : defines
  subscription_plans ||--o{ subscription_features : grants
  subscriptions ||--o{ subscription_payments : "paid by"
```

## 2. Catalog and inventory

```mermaid
erDiagram
  product_categories ||--o{ product_categories : parent
  product_categories ||--o{ products : groups
  tax_rates ||--o{ products : applies
  products ||--|{ product_variants : has
  products ||--o{ product_images : shows
  product_variants ||--|{ product_units : "sold as"
  units ||--o{ product_units : names
  product_variants ||--o{ product_barcodes : identified
  product_units ||--o{ product_prices : priced
  branches ||--o{ inventory : stocks
  product_variants ||--o{ inventory : counted
  product_variants ||--o{ inventory_movements : moves
  stock_adjustments ||--|{ stock_adjustment_items : lines
  stock_transfers ||--|{ stock_transfer_items : lines
```

## 3. Sales, customers, cash

```mermaid
erDiagram
  customers ||--o{ sales : buys
  cash_sessions ||--o{ sales : records
  sales ||--|{ sale_items : contains
  sales ||--o{ sale_payments : "paid with"
  sales ||--o{ sale_discounts : reduced
  sales ||--o{ sale_returns : "returned by"
  sale_returns ||--|{ sale_return_items : lines
  sale_items ||--o{ sale_return_items : "returns from"
  sale_returns ||--o{ refunds : "pays back"
  customers ||--o{ customer_transactions : ledger
  customers ||--o{ customer_payments : pays
  customers ||--o{ customer_addresses : has
  cash_sessions ||--o{ cash_movements : ledger
```

## 4. Purchasing and expenses

```mermaid
erDiagram
  suppliers ||--o{ purchases : supplies
  purchases ||--|{ purchase_items : lines
  purchases ||--o{ purchase_receipts : "received by"
  purchase_receipts ||--|{ purchase_receipt_items : lines
  purchase_items ||--o{ purchase_receipt_items : fulfils
  purchases ||--o{ purchase_payments : "paid by"
  suppliers ||--o{ supplier_transactions : ledger
  suppliers ||--o{ supplier_payments : paid
  expense_categories ||--o{ expenses : classifies
```

## 5. Ledger postings

This table is the integrity contract. Each row happens in one local transaction and one server transaction.

| Business event | inventory_movements | customer / supplier transactions | cash_movements |
|---|---|---|---|
| Sale | `SALE` (−) per tracked line | `SALE_CREDIT` (+credit_amount) | `SALE` (+cash amount) |
| Return | `SALE_RETURN` (+) if `restock` | `RETURN_CREDIT` (−credit_reduction) | `REFUND` (−cash refunded) |
| Customer payment | — | `PAYMENT` (−) | `CUSTOMER_PAYMENT` (+) if cash |
| Purchase receipt | `PURCHASE_RECEIPT` (+) | `PURCHASE` (+received value) | — |
| Purchase payment | — | `PAYMENT` (−) | `PURCHASE_PAYMENT` (−) if cash |
| Supplier payment | — | `PAYMENT` (−) | `SUPPLIER_PAYMENT` (−) if cash |
| Adjustment | `ADJUSTMENT`, `DAMAGE`, `EXPIRY`, `STOCKTAKE`, `OPENING` | — | — |
| Transfer | `TRANSFER_OUT` on send, `TRANSFER_IN` on receive | — | — |
| Expense | — | — | `EXPENSE` (−) if cash |

## 6. Delete behaviour

| Parent | Behaviour |
|---|---|
| Product or variant | Soft delete. Past sale items keep snapshots and the reference. |
| Category | Soft delete; products move to "uncategorised". |
| Customer or supplier | Soft delete only when balance is zero (local check). If a balance arrives afterwards from another device, the record is restored and flagged. |
| Member | Status `REMOVED`; never deleted. |
| Branch, device | Deactivated or revoked. |
| Any fact | Never deleted. All foreign keys are `ON DELETE RESTRICT`. |

## 7. Local and cloud mapping

| PostgreSQL | Dexie | Direction | Change feed entity |
|---|---|---|---|
| organizations, branches | same names | pull | `organization`, `branch` |
| organization_members, user_roles, role_permissions | `members` (flattened), `roles` | pull | `member`, `role` |
| organization_settings, branch_settings | `settings` | both | `setting` |
| units, tax_rates, product_categories | `units`, `taxRates`, `productCategories` | pull (categories both) | `unit`, `taxRate`, `category` |
| products, product_variants, product_units, product_barcodes, product_prices, product_images | camelCase equivalents | both | `product` (one aggregate) |
| customers, customer_addresses | same | both | `customer` |
| customer_transactions, customer_payments | same | both | `customerTransaction`, `customerPayment` |
| suppliers and ledgers | same | both | `supplier`, `supplierTransaction`, `supplierPayment` |
| sales, sale_items, sale_payments, sale_discounts | same | both | `sale` (aggregate) |
| sale_returns, sale_return_items, refunds | same | both | `saleReturn` (aggregate) |
| inventory / inventory_movements | same | both (server projection wins) | `inventory` / `inventoryMovement` |
| stock_adjustments, stock_transfers with items | same | both | `stockAdjustment`, `stockTransfer` |
| purchases, items, receipts, payments | same | both | `purchase` (aggregate) |
| expense_categories, expenses | same | both | `expenseCategory`, `expense` |
| cash_sessions, cash_movements | same | both | `cashSession` (aggregate) |
| sync_conflicts | `syncConflicts` | pull | `syncConflict` |
| sync_operations | `syncOperations` | push | — |
| quarantined_operations, bootstrap_sessions | none (rows marked `QUARANTINED` in `syncOperations`) | server only | — |
| subscriptions | `meta.entitlementToken` | pull | `entitlement` |
| audit_logs, sessions, SaaS tables, change_log | none | server only | — |

Branch filtering on pull: rows with `branch_id` null go to every device; others only to devices of that branch.
