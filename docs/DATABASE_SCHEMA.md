# Database Schema

PostgreSQL 16 or later (cloud) and IndexedDB via Dexie (device). Relationships and diagrams: DATABASE_RELATIONSHIPS.md.

## 1. Conventions

The SQL below is design notation. The three macros expand into columns.

```
{T}  id uuid PK, organization_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
     UNIQUE (organization_id, id)
{M}  {T} + updated_at timestamptz NOT NULL, version int NOT NULL DEFAULT 1,
     deleted_at timestamptz NULL, created_by uuid, updated_by uuid,           -- member ids
     last_seq bigint     -- change sequence of the last write; orders pulled changes
{F}  {T} + branch_id uuid NOT NULL, device_id uuid NULL, created_by uuid NOT NULL,
     occurred_at timestamptz NOT NULL,   -- device clock
     business_date date NOT NULL,        -- branch time zone, set by the device
     op_id uuid NOT NULL                 -- operation that created the row
```

- All foreign keys between tenant tables are **composite** `(organization_id, x_id)`, so a cross-tenant reference is impossible.
- Money: `bigint` minor units. Quantity: `numeric(14,3)`. Unit cost rates: `numeric(19,4)` (wire: integer `...E4`). Rates: `int` basis points. Never `float`.
- Enumerations: `text` with a `CHECK`, which is easier to extend than PostgreSQL enums.
- **No arithmetic CHECK constraints on device-submitted facts** and no uniqueness constraints that a legitimate offline action could violate (SKU, barcode, phone, receipt number). Those are validated and flagged, because a constraint failure would lose a real transaction.
- Fact rows are never updated or deleted, except the named derived or one-way status columns.

**Reading the notation.** A column without a type is `text`, except: `*_id` and `*_by` are `uuid`; `*_at` is `timestamptz`; `is_*`, `allows_*`, `track_*` are `boolean`; `sort_order`, `line_no`, `*_count`, `*_version` are `int`; money columns are `bigint`. A column is **NOT NULL unless** it is marked `NULL` or listed here:

| Table | Nullable columns |
|---|---|
| all `{M}` | `deleted_at`, `created_by`, `updated_by`, `last_seq` |
| users | `email`, `phone` (at least one present), `password_hash`, `locked_until` |
| branches | `address`, `phone` |
| products, variants | `category_id`, `tax_rate_id`, `name_alt`, `description`, `sku`, `standard_cost`, `low_stock_threshold` |
| categories, expense categories, units | `parent_id`, `name_alt`, `name_my` |
| customers, suppliers, addresses | `phone`, `note`, `credit_limit`, `label` |
| sales and children | `customer_id`, `cash_session_id`, `note`, `sku`, `barcode`, `unit_cost`, `tendered`, `change_given`, `reference`, `sale_item_id` (order discount), `approved_by`, `credit_approved_by` |
| payments, returns, expenses, cash | `reference`, `note`, `reason`, `cash_session_id`, `voided_*`, `closed_*`, `expected_amount`, `counted_amount`, `difference` |
| devices and sync | `revoked_at`, `replaced_by_device_id`, `last_seen_at`, `push_only_since`, `resolved_*`, `resolution`, `decided_*`, `decision_reason`, `result`, `branch_id` where a row is organization-wide |
| subscriptions | `trial_ends_at`, `scheduled_plan_id`, `overrides`, `reviewed_*`, `reject_reason` |
| user_roles, staff_invitations | `branch_id`, `accepted_at` |
| sessions and tokens | `used_at`, `rotated_at`, `revoked_at` |
| ledgers, movements, purchasing, transfers | `ref_type`, `ref_id`, `reason`, `approved_by`, `unit_cost`, `average_cost`, `ordered_at`, `cancel_reason`, `void_reason`, `sent_at`, `received_at` |
| other | `product_barcodes.product_unit_id`, `product_prices.branch_id`, `change_log.branch_id`, `received_ip`, `completed_at`, `device_authorizations.reason`, `idempotency_keys.status_code` and `response`, and in `audit_logs` `organization_id`, `device_id`, `before`, `after`, `ip` |

## 2. Identity and access

```sql
users({id uuid PK}, email citext UNIQUE, phone text UNIQUE, password_hash text,  -- null for PIN-only staff
      name text NOT NULL, locale text DEFAULT 'my', status text,
      failed_login_count int DEFAULT 0, locked_until, created_at, updated_at)
organizations({id PK}, name, currency_code char(3) DEFAULT 'MMK', currency_exponent smallint DEFAULT 0,
      default_locale, status, {version, created_at, updated_at, deleted_at})
      -- currency fields are immutable once any sale exists
branches({M}, code text NOT NULL, name, address, phone, time_zone text DEFAULT 'Asia/Yangon', is_active,
      UNIQUE (organization_id, code))
organization_members({M}, user_id → users, display_name, pin_verifier text,  -- Argon2id encoded string
      status CHECK IN ('ACTIVE','SUSPENDED','REMOVED'), permissions_version int,
      UNIQUE (organization_id, user_id))
roles({M}, name, is_system bool)              -- OWNER, MANAGER, CASHIER, STOCK_CLERK seeded per org
permissions({id PK}, code text UNIQUE, description)   -- global catalogue, see SECURITY.md
role_permissions(organization_id, role_id, permission_id, PK(role_id, permission_id))
user_roles({T}, member_id, role_id, branch_id NULL)   -- NULL = all branches
staff_invitations({T}, email_or_phone, role_id, branch_id, token_hash, expires_at, accepted_at)
user_sessions({id PK}, user_id, refresh_token_hash UNIQUE, family_id, expires_at, rotated_at, revoked_at)
password_reset_tokens({id PK}, user_id, token_hash UNIQUE, expires_at, used_at)
device_challenges({id PK}, device_id, purpose CHECK IN ('TOKEN','QUARANTINE'),
      nonce_hash UNIQUE, expires_at, used_at)     -- single use, 120 s
idempotency_keys({id PK}, scope text, key text, request_hash bytea, status_code int, response jsonb, expires_at,
      UNIQUE (scope, key))           -- online POSTs only; sync uses sync_operations
organization_settings({M}, key text, value jsonb, UNIQUE (organization_id, key))
branch_settings({M}, branch_id, key text, value jsonb, UNIQUE (organization_id, branch_id, key))
```

Settings are one row per key so that two people changing different settings never conflict.

## 3. Devices

```sql
devices({T}, branch_id, installation_id uuid, device_code text, name, public_key jsonb,  -- ECDSA P-256 JWK
      platform, app_version, status CHECK IN ('ACTIVE','REVOKED','REPLACED'),
      registered_by, revoked_at, replaced_by_device_id, last_seen_at,
      access_mode CHECK IN ('FULL','PUSH_ONLY') DEFAULT 'FULL', push_only_since,  -- plan downgrade
      UNIQUE (organization_id, branch_id, device_code))        -- codes are never reused
device_sessions({T}, device_id, token_jti uuid UNIQUE, issued_at, expires_at, ip)
device_authorizations({T}, device_id, action CHECK IN ('REGISTERED','REVOKED','RESTORED','REPLACED'),
      actor_member_id, reason)                                  -- append-only history
device_sync_states(organization_id, device_id PK, last_device_seq bigint, pulled_seq bigint,
      last_push_at, last_pull_at, storage_usage_bytes bigint, storage_quota_bytes bigint, pending_count int, rejected_count int, clock_offset_ms int,
      payload_version int, bootstrap_status text, updated_at)
```

The requirement list also names `sync_device_states`. It is the same concept, so only `device_sync_states` exists (ADR-26).

## 4. Catalog

```sql
units({M}, code, name_en, name_my, allows_fraction bool)
tax_rates({M}, name, rate_bp int CHECK (rate_bp >= 0), is_inclusive bool, is_active)
product_categories({M}, parent_id NULL, name, name_alt, sort_order int)
products({M}, category_id NULL, name text NOT NULL, name_alt text, description, tax_rate_id NULL,
      track_stock bool DEFAULT true, is_active bool DEFAULT true)
product_images({M}, product_id, object_key, sha256, content_type, size_bytes int,
      width int, height int, sort_order)
      -- partial unique index (organization_id, product_id, sha256) WHERE deleted_at IS NULL
product_variants({M}, product_id NOT NULL, name text, sku text, base_unit_id, standard_cost bigint,
      low_stock_threshold numeric(14,3), is_default bool, is_active bool)
      -- every product has at least one variant
product_units({M}, variant_id, unit_id, factor numeric(14,3) CHECK (factor > 0), is_base bool,
      UNIQUE (organization_id, variant_id, unit_id))
product_barcodes({M}, variant_id, product_unit_id NULL, code text NOT NULL)
product_prices({M}, variant_id, product_unit_id, price_type CHECK IN ('RETAIL','WHOLESALE'),
      branch_id NULL, amount bigint CHECK (amount >= 0))
      -- unique on (variant, unit, type, coalesce(branch)); id = UUIDv5 of that key
```

Indexes: `(organization_id, sku)`, `(organization_id, code)` on barcodes, `(organization_id, category_id) WHERE deleted_at IS NULL`, and a trigram index on `name`, `name_alt` for cloud search.

`product_units` and `product_prices` use deterministic ids, so two devices that create the same price offline produce the same row instead of violating uniqueness.

## 5. Customers and suppliers

```sql
customers({M}, name, phone, note, credit_limit bigint NULL,
      balance bigint NOT NULL DEFAULT 0)  -- projection; positive = customer owes us
customer_addresses({M}, customer_id, label, address)
customer_transactions({F}, customer_id, type CHECK IN ('SALE_CREDIT','PAYMENT','RETURN_CREDIT',
      'ADJUSTMENT','OPENING'), amount bigint,   -- signed
      ref_type, ref_id, reason, approved_by)    -- reason required for ADJUSTMENT, OPENING
customer_payments({F}, customer_id, method, amount bigint CHECK (amount > 0), verification_status,
      reference, cash_session_id, note)
suppliers({M}, name, phone, note, balance bigint DEFAULT 0)  -- positive = we owe supplier
supplier_transactions({F}, supplier_id, type CHECK IN ('PURCHASE','PAYMENT','ADJUSTMENT','OPENING'),
      amount bigint, ref_type, ref_id, reason, approved_by)
supplier_payments({F}, supplier_id, method, amount, reference, cash_session_id, note)
```

Indexes: `(organization_id, phone)`, `(organization_id, customer_id, occurred_at)`.

## 6. Sales

```sql
sales({F}, receipt_number text NOT NULL, customer_id NULL, cash_session_id NULL,
      price_type, currency_code, currency_exponent, credit_approved_by,
      subtotal bigint,             -- sum of line gross
      line_discount_total bigint, order_discount_total bigint,
      tax_total bigint,            -- all tax, inclusive and exclusive
      tax_added bigint,            -- exclusive tax only
      rounding_amount bigint,      -- may be negative
      total bigint,                -- subtotal - discounts + tax_added + rounding_amount
      paid_total bigint, credit_amount bigint,     -- paid_total + credit_amount = total
      receipt_snapshot jsonb,      -- shop name, address, footer, cashier name at sale time
      note,
      return_status CHECK IN ('NONE','PARTIAL','FULL') DEFAULT 'NONE',  -- derived
      last_seq bigint)
sale_items({T}, sale_id, line_no int, variant_id, product_unit_id,
      product_name, variant_name, sku, barcode, unit_name, unit_factor numeric(14,3),  -- snapshots
      quantity numeric(14,3) CHECK (quantity > 0), unit_price bigint,
      unit_cost numeric(19,4),     -- per base unit, as known to the device
      gross_amount bigint, discount_amount bigint, order_discount_share bigint,
      tax_rate_bp int, tax_inclusive bool, tax_amount bigint, net_total bigint,
      UNIQUE (sale_id, line_no))
sale_discounts({T}, sale_id, sale_item_id NULL, kind CHECK IN ('AMOUNT','PERCENT'), value bigint,
      amount bigint, limit_bp int, reason, approved_by)   -- limit_bp: limit applied by the device
sale_payments({T}, sale_id, method CHECK IN ('CASH','KBZPAY','WAVEPAY','BANK_TRANSFER','CARD','OTHER'),
      amount bigint, tendered bigint NULL, change_given bigint NULL,
      verification_status CHECK IN ('NOT_REQUIRED','UNVERIFIED','CASHIER_CONFIRMED','GATEWAY_VERIFIED'),
      reference)
sale_returns({F}, original_sale_id, return_number, reason_code, note, total bigint,
      credit_reduction bigint, refund_total bigint, cash_session_id, approved_by)
sale_return_items({T}, sale_return_id, sale_item_id, quantity numeric(14,3), amount bigint,
      tax_amount bigint, restock bool)
refunds({F}, sale_return_id, method, amount bigint, verification_status, reference, cash_session_id)
```

Indexes: `sales (organization_id, branch_id, business_date)`, `(organization_id, receipt_number)`, `(organization_id, customer_id)`; `sale_items (sale_id)`, `(organization_id, variant_id)`; `sale_returns (original_sale_id)`.

Snapshots make history independent of later product, price or tax edits.

## 7. Inventory

```sql
inventory({id PK = UUIDv5(branch_id, variant_id)}, organization_id, branch_id, variant_id,
      quantity numeric(14,3) NOT NULL DEFAULT 0,   -- may be negative
      average_cost numeric(19,4), last_seq bigint, updated_at,
      UNIQUE (organization_id, branch_id, variant_id))
inventory_movements({F}, variant_id, quantity numeric(14,3) NOT NULL,  -- signed, base units
      type CHECK IN ('OPENING','SALE','SALE_RETURN','PURCHASE_RECEIPT','ADJUSTMENT','DAMAGE',
      'EXPIRY','STOCKTAKE','TRANSFER_OUT','TRANSFER_IN'),
      unit_cost numeric(19,4), ref_type, ref_id, reason)
stock_adjustments({F}, reason_code CHECK IN ('OPENING','STOCKTAKE','DAMAGE','EXPIRY','CORRECTION'), note)
stock_adjustment_items({T}, stock_adjustment_id, variant_id, quantity_delta, expected_quantity, counted_quantity)
stock_transfers({M}, from_branch_id, to_branch_id, status CHECK IN ('DRAFT','SENT','RECEIVED','CANCELLED'),
      sent_at, received_at)
stock_transfer_items({T}, stock_transfer_id, variant_id, quantity_sent, quantity_received)
```

Invariant: `inventory.quantity = SUM(inventory_movements.quantity)` per branch and variant. A nightly job verifies it.

Average cost on receipt of quantity q at cost c: if stock before is zero or negative, the average becomes c; otherwise `(before × avg + q × c) / (before + q)`. The server computes the authoritative value in arrival order.

Index: `inventory_movements (organization_id, branch_id, variant_id, occurred_at)`, `(ref_type, ref_id)`.

## 8. Purchasing

```sql
purchases({M}, branch_id, supplier_id, purchase_number, status CHECK IN ('DRAFT','ORDERED',
      'PARTIALLY_RECEIVED','RECEIVED','CANCELLED'), ordered_at, total bigint, note, cancel_reason)
purchase_items({T}, purchase_id, variant_id, product_unit_id, unit_factor, ordered_quantity,
      received_quantity, unit_cost bigint, line_total bigint)
purchase_receipts({F}, purchase_id, note)
purchase_receipt_items({T}, purchase_receipt_id, purchase_item_id, quantity, unit_cost bigint)
purchase_payments({F}, purchase_id, method, amount, reference, cash_session_id)
```

A purchase can be created already received (the common walk-in supplier case). `supplier_payments` pays down a balance; `purchase_payments` is money paid against one purchase. Both post `supplier_transactions`.

## 9. Finance

```sql
expense_categories({M}, name, name_alt, is_active)
expenses({F}, category_id, amount bigint CHECK (amount > 0), method, note, cash_session_id,
      voided_at, voided_by, void_reason)             -- one-way status change
cash_sessions({F}, status CHECK IN ('OPEN','CLOSED'), opening_float bigint, closed_at, closed_by,
      expected_amount bigint, counted_amount bigint, difference bigint, note, last_seq)
cash_movements({F}, cash_session_id, type CHECK IN ('OPENING','SALE','REFUND','CASH_IN','CASH_OUT',
      'CUSTOMER_PAYMENT','SUPPLIER_PAYMENT','PURCHASE_PAYMENT','EXPENSE'), amount bigint,  -- signed
      ref_type, ref_id, note)
```

Expected cash = sum of the session's movements. Change given is already netted out of `SALE`.

## 10. Synchronization

```sql
organization_sync_heads(organization_id PK, last_seq bigint NOT NULL, sync_epoch uuid NOT NULL)
change_log(organization_id, seq bigint, entity_type text, entity_id uuid, branch_id uuid NULL,
      action CHECK IN ('UPSERT','DELETE'), changed_at,
      PK (organization_id, seq, entity_type, entity_id))   -- one seq per operation, many rows
sync_operations(organization_id, op_id uuid, device_id, device_seq bigint, type, payload_version int,
      branch_id, payload jsonb, payload_hash bytea, actor_member_id, occurred_at, received_at,
      status CHECK IN ('APPLIED','APPLIED_WITH_CONFLICT'), result jsonb, server_seq bigint, batch_id,
      PK (organization_id, op_id), UNIQUE (device_id, device_seq))   -- idempotency record
sync_batches({T}, device_id, op_count, applied_count, duplicate_count, rejected_count, duration_ms)
sync_rejections({T}, device_id, op_id, code, details jsonb, attempts int, resolved_at,
      UNIQUE (organization_id, op_id))
sync_conflicts({T}, branch_id NULL, op_id, device_id, type, severity CHECK IN ('INFO','WARNING','CRITICAL'),
      entity_type, entity_id, details jsonb, status CHECK IN ('OPEN','RESOLVED','DISMISSED'),
      resolution jsonb, resolved_by, resolved_at, last_seq bigint)
quarantined_operations({T}, device_id, branch_id, op_id, device_seq bigint, envelope jsonb,
      envelope_hash bytea, received_via CHECK IN ('DEVICE','RECOVERY'), received_ip,
      decision CHECK IN ('PENDING','APPLIED','DISCARDED') DEFAULT 'PENDING',
      decided_by, decided_at, decision_reason, result jsonb,
      UNIQUE (organization_id, device_id, op_id))
bootstrap_sessions({T}, device_id, snapshot_cursor bigint, manifest jsonb, expires_at, completed_at)
```

`sync_checkpoints` exists only on the device. The server's view of each device is `device_sync_states`.

## 11. SaaS and audit

```sql
subscription_plans({id PK}, code UNIQUE, name, price_amount bigint, currency_code, billing_interval, is_public)
subscription_features({id PK}, plan_id, key text, value jsonb, UNIQUE (plan_id, key))
subscriptions({T}, plan_id, status CHECK IN ('TRIALING','ACTIVE','GRACE','EXPIRED','CANCELLED'),
      current_period_start, current_period_end, trial_ends_at, cancel_at_period_end bool,
      scheduled_plan_id, overrides jsonb, UNIQUE (organization_id))
subscription_payments({T}, subscription_id, method CHECK IN ('KBZPAY','WAVEPAY','BANK_TRANSFER'),
      amount bigint, transaction_ref, proof_object_key,
      plan_id, months int CHECK (months > 0), expected_amount bigint,   -- price x months at submission
      status CHECK IN ('PENDING_REVIEW','APPROVED','REJECTED'), reviewed_by, reviewed_at, reject_reason,
      UNIQUE (method, transaction_ref) WHERE status <> 'REJECTED')
platform_admins({id PK}, user_id, role, totp_secret_encrypted)
audit_logs({id PK}, organization_id NULL, actor_type, actor_id, device_id, action, entity_type, entity_id,
      before jsonb, after jsonb, ip, occurred_at, received_at)   -- append-only
```

## 12. Tenant isolation, deletion, audit

1. Services take `organizationId` from the authenticated context only.
2. Composite foreign keys (section 1).
3. Row Level Security on every tenant table as a second barrier (ADR-54): `USING (current_setting('app.platform', true) = 'on' OR organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)` with the same `WITH CHECK`. `organizations` is matched on `id`; `audit_logs` on `organization_id`, so platform rows (`organization_id IS NULL`) need `app.platform = 'on'`. The API sets `app.org_id` with `set_config('app.org_id', $1, true)` inside each transaction, never per pooled connection. Only platform-operator routes (separate token audience) set `set_config('app.platform', 'on', true)` inside their transaction. A missing or empty setting fails closed and hides every row. The application database role (`pos_app`) does not own the tables, cannot bypass RLS, and has no `UPDATE` or `DELETE` on `audit_logs`.
4. Deletion: master data is soft-deleted and emits a `DELETE` tombstone. Facts and audit logs are never deleted by application code. Tenant erasure is a separate, reviewed operator procedure.
5. `version` increments on every master-data update.

## 13. Cloud migrations and offline devices

Devices may be months behind. Use expand → migrate → contract. The API keeps accepting every released `payloadVersion` through upcasters. Pulled DTOs only gain optional fields within a protocol version. A column is dropped only when no active device depends on it.

## 14. Device database (Dexie)

Database name: `pos-{organizationId}`. Records use the same `camelCase` shape as wire DTOs plus local-only fields.

IndexedDB cannot index `null` or booleans. Indexed flags are stored as `0 | 1`.

```ts
db = new Dexie(`pos-${orgId}`, { chromeTransactionDurability: 'strict' });
db.version(1).stores({
  meta: 'key',               // deviceId, branchId, deviceCode, nextDeviceSeq, receiptCounters,
                             // bootstrapState, syncEpoch, clockOffsetMs, entitlementToken
  deviceKeys: 'id',          // non-extractable CryptoKey
  organizations: 'id', branches: 'id', members: 'id, status', roles: 'id',
  settings: 'id, key',
  units: 'id', taxRates: 'id', productCategories: 'id, parentId',
  products: 'id, categoryId, isActive', productImages: 'id, productId',
  productVariants: 'id, productId, sku', productUnits: 'id, variantId',
  productBarcodes: 'id, code, variantId',
  productPrices: 'id, [variantId+productUnitId+priceType]',
  customers: 'id, phone, nameNormalized', customerAddresses: 'id, customerId',
  customerTransactions: 'id, [customerId+occurredAt], unconfirmed, opId',
  customerPayments: 'id, customerId, businessDate, opId',
  suppliers: 'id, phone, nameNormalized',
  supplierTransactions: 'id, [supplierId+occurredAt], unconfirmed, opId',
  supplierPayments: 'id, supplierId, opId',
  sales: 'id, receiptNumber, businessDate, customerId, occurredAt, opId',
  saleItems: 'id, saleId, variantId', saleDiscounts: 'id, saleId', salePayments: 'id, saleId, method',
  saleReturns: 'id, originalSaleId, businessDate, opId', saleReturnItems: 'id, saleReturnId, saleItemId',
  refunds: 'id, saleReturnId, opId',
  inventory: 'id, [branchId+variantId], variantId',
  inventoryMovements: 'id, [branchId+variantId+occurredAt], refId, unconfirmed, opId',
  stockAdjustments: 'id, businessDate, opId', stockAdjustmentItems: 'id, stockAdjustmentId',
  stockTransfers: 'id, status', stockTransferItems: 'id, stockTransferId',
  purchases: 'id, supplierId, status', purchaseItems: 'id, purchaseId',
  purchaseReceipts: 'id, purchaseId, opId', purchaseReceiptItems: 'id, purchaseReceiptId',
  purchasePayments: 'id, purchaseId, opId',
  expenseCategories: 'id', expenses: 'id, categoryId, businessDate, opId',
  cashSessions: 'id, status, occurredAt', cashMovements: 'id, cashSessionId, type, opId',
  carts: 'id, status, updatedAt',                       // local only
  syncOperations: 'opId, &deviceSeq, [status+deviceSeq], entityId',
  syncCheckpoints: 'stream',
  syncConflicts: 'id, status, entityId',
  pendingUploads: 'id, productId',                      // {sha256, contentType, blob, width, height,
                                                        //  sortOrder, attemptCount, nextAttemptAt, lastError}
  localAuditEvents: 'id, occurredAt'
});
```

Local-only fields:

| Field | On | Meaning |
|---|---|---|
| `opId` | fact rows | Links to the outbox; drives the per-record sync badge |
| `serverSeq`, `unconfirmed` | ledger rows | Watermark overlay (SYNC_ENGINE.md §7) |
| `serverQtyMilli` / `serverBalance`, `lastSeq` | `inventory`, `customers`, `suppliers` | Server value beside the displayed value |
| `nameNormalized` | searchable rows | NFC Unicode, lower case, ASCII digits |

`members` carries the flattened effective permission codes for this branch. There is no local receipts table: a receipt is rendered from the sale and its `receiptSnapshot`, so reprints are identical.

### 14.1 Local transaction boundaries

Every transaction also includes `syncOperations` and `meta`.

| Use case | Other tables written together |
|---|---|
| Complete sale | sales, saleItems, saleDiscounts, salePayments, inventory, inventoryMovements, customers, customerTransactions, cashMovements, carts |
| Return and refund | saleReturns, saleReturnItems, refunds, sales, inventory, inventoryMovements, customers, customerTransactions, cashMovements |
| Receive purchase | purchases, purchaseItems, purchaseReceipts, purchaseReceiptItems, inventory, inventoryMovements, suppliers, supplierTransactions |
| Adjust stock | stockAdjustments, stockAdjustmentItems, inventory, inventoryMovements |
| Product create or edit | products, productVariants, productUnits, productBarcodes, productPrices, pendingUploads (plus inventory tables for opening stock) |
| Customer payment | customerPayments, customerTransactions, customers, cashMovements |
| Supplier or purchase payment | supplierPayments or purchasePayments, supplierTransactions, suppliers, cashMovements |
| Balance adjustment | customerTransactions or supplierTransactions, customers or suppliers |
| Expense record or void | expenses, cashMovements |
| Cash in or out; open session | cashMovements, cashSessions |
| Close cash session | cashSessions |

### 14.2 Local migrations

1. Schema versions are append-only. A released `version(n)` block is never edited.
2. Changes are additive. A table is removed only two releases after the last write to it.
3. `syncOperations` is never cleared and stored payloads are never rewritten; the server upcasts old `payloadVersion`s.
4. Before upgrading, the app opens the existing database without declaring a version, and copies unsynced operations to an OPFS (or Cache API) backup file.
5. Upgrade functions run inside the IndexedDB version-change transaction. A thrown error aborts it and leaves the old version intact; the app then shows recovery mode and does not delete anything.
6. Other tabs close on `versionchange`. The service worker activates a new build only when the cart is empty and the user accepts.
7. IndexedDB versions cannot be downgraded. A bad release is fixed by a new, higher version.

## 15. Ownership, uniqueness and indexes

| Scope | Tables | Rule |
|---|---|---|
| Global | users, permissions, subscription_plans, subscription_features, platform_admins, user_sessions, password_reset_tokens, device_challenges, idempotency_keys | No RLS; reached only through auth and platform services. `audit_logs` is RLS-protected like a tenant table; its `organization_id` may be null only when `app.platform = 'on'` |
| Organization | catalog, customers, suppliers, settings, roles, subscriptions, conflicts, `organizations` (matched on `id`) | RLS by organization (or by `app.platform = 'on'`) |
| Branch | devices, facts (`{F}`), inventory, purchases, branch_settings | RLS by organization; branch filtered in services from `user_roles` and the device token |
| Child | sale, return, adjustment, transfer and purchase lines | Branch and deletion follow the parent; composite FK to the parent |

Additional constraints and indexes (hand-written in migrations):

| Table | Constraint or index |
|---|---|
| quarantined_operations | `(organization_id, decision, device_id, device_seq)` |
| sync_operations | `(organization_id, device_id, device_seq)` |
| change_log | PK covers pull by `seq`; `(changed_at)` for retention |
| device_challenges, idempotency_keys, bootstrap_sessions | `(expires_at)` for cleanup |
| customer_payments, supplier_payments, expenses, cash_sessions | `(organization_id, branch_id, business_date)` |
| expense_categories, expenses | `(organization_id, category_id)` |
| product_images | `(organization_id, product_id, sort_order)` |
| subscription_payments | `(status, created_at)` for the review queue |
