# API Specification

Base path `/v1`. JSON over HTTPS. OpenAPI is generated from the code, and the shared Zod schemas are the source of validation.

## 1. Conventions

- **Authentication types:** `Public`; `User` (web access token, 15 min); `Device` (device access token, 15 min); `Platform` (operator with TOTP).
- **Tenant** comes from the token. No request body or query carries an `organizationId` for authorization.
- **Writes of business facts happen only through `POST /v1/sync/push`.** Sales, returns, refunds, movements, purchases, expenses and cash have read endpoints only.
- Lists: `?limit=50&cursor=…` → `{"items":[],"nextCursor":null}`. `limit` ≤ 200.
- Money: integer minor units. Quantity: `qtyMilli`. Ids: UUID. Instants: ISO 8601 UTC.
- **Idempotency:** non-sync `POST`s that create accept `Idempotency-Key` (kept 24 h; same key and different body → `409`). `PATCH` sends `version` and gets `409 VERSION_CONFLICT` if stale. `GET`, `PUT`, `DELETE` are naturally idempotent.

### 1.1 Errors (RFC 9457)

```json
{"type":"about:blank","title":"Validation failed","status":422,"code":"VALIDATION_FAILED",
 "requestId":"req_01J…","errors":[{"path":"name","code":"required"}]}
```

Every endpoint may return `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `422 VALIDATION_FAILED`, `429 RATE_LIMITED`, `500 INTERNAL`. Resources of another tenant return `404 NOT_FOUND`. "Errors" below lists only additional codes.

### 1.2 DTO mapping (derived representations)

Request and response objects are the DATABASE_SCHEMA.md columns in `camelCase`, with these rules. Anything not covered by them is a mismatch and must be fixed.

| Rule | Detail |
|---|---|
| Never sent | `organization_id`, `password_hash`, `*_token_hash`, `nonce_hash`, `totp_secret_encrypted`, `object_key` (except in upload flows), `request_hash`, `payload_hash`. `pin_verifier` only in device bootstrap and pull for members of that branch |
| Unit and cost fields (ADR-53) | Every `numeric(14,3)` quantity or factor becomes an integer ending in `Milli` (× 1000): `quantity` → `qtyMilli`, `unit_factor`/`factor` → `unitFactorMilli`/`factorMilli`, `ordered_quantity`/`received_quantity` → `orderedQuantityMilli`/`receivedQuantityMilli`, `quantity_delta`/`expected_quantity`/`counted_quantity` → `quantityDeltaMilli`/`expectedQuantityMilli`/`countedQuantityMilli`, `low_stock_threshold` → `lowStockThresholdMilli`. Every `numeric(19,4)` cost becomes an integer ending in `E4` (× 10,000): `unit_cost` on `sale_items` and `inventory_movements` → `unitCostE4`, `average_cost` → `averageCostE4`. `bigint` money and costs (`unit_price`, `standard_cost`, `purchase_items.unit_cost`, `purchase_receipt_items.unit_cost`, `line_total`) stay unsuffixed minor units |
| Nullability and types | As in DATABASE_SCHEMA.md §1; a nullable column is an optional or `null` field |
| Server managed (ignored or refused on input) | `created_at`, `updated_at`, `deleted_at`, `version` (except as the concurrency value), `last_seq`, `created_by`, `updated_by`, projections (`balance`, `return_status`) |
| Derived | `Member.roles[]` and `permissions[]` from `user_roles` and `role_permissions`; product aggregate from six catalog tables; device `syncState` from `device_sync_states`; subscription `usage` = counts of active devices, members, branches and products; report figures by aggregation |

## 2. Authentication

| Endpoint | Auth | Request → Response | Validation · errors · notes |
|---|---|---|---|
| `POST /auth/register` | Public | `{name,email,phone?,password,organizationName,branchName,branchCode,pin}` → `201 {user,organization,branch,accessToken}` | email required (ADR-48, to be confirmed); password ≥ 10; PIN 6 digits · `409 ACCOUNT_EXISTS` · Idempotency-Key |
| `POST /auth/login` | Public | `{identifier,password}` → `{accessToken,user,memberships[]}` + refresh cookie | `401 INVALID_CREDENTIALS`, `423 LOCKED` (`failed_login_count`, `locked_until`) |
| `POST /auth/refresh` | Cookie + CSRF header | — → `{accessToken}` + rotated cookie | `401 REFRESH_REUSED` revokes the token family |
| `POST /auth/logout` | User | — → `204` | Idempotent |
| `POST /auth/password/forgot` | Public | `{identifier}` → `202` | Same answer whether or not the account exists |
| `POST /auth/password/reset` | Public | `{token,password}` → `204` | `410 TOKEN_EXPIRED`; revokes sessions |
| `POST /auth/invitations/accept` | Public | `{token,name,password,pin}` → `201` | `410 INVITATION_EXPIRED` |
| `POST /auth/device-challenge` | Public | `{deviceId,purpose:"TOKEN"\|"QUARANTINE"}` → `{nonce,expiresAt}` | 32 random bytes, 120 s, rate limited. Answers the same way for unknown and revoked devices |
| `POST /auth/device-token` | Public + signature | `{deviceId,nonce,signature}` → `{accessToken,expiresIn,syncEpoch,serverTime}` | Signature: §9.2 · `401 BAD_SIGNATURE`, `403 DEVICE_REVOKED` (also for `REPLACED`) · nonce single use |
| `POST /platform/auth/login` | Public | `{email,password,totp}` → `{accessToken}` (audience `platform`) | `401 INVALID_CREDENTIALS`, `423 LOCKED` |

## 3. Organization, branches, staff, roles

All `User`.

| Endpoint | Permission | Request → Response | Validation · errors |
|---|---|---|---|
| `GET /organizations/current` | member | → `Organization` | |
| `PATCH /organizations/current` | `settings.manage` | `{version,name?,defaultLocale?}` → `Organization` | currency immutable after first sale · `409 VERSION_CONFLICT` |
| `GET /branches` | member | → list of `Branch` | |
| `POST /branches` | `settings.manage` | `{name,code,address?,phone?,timeZone}` → `201` | code `[A-Z0-9]{2,6}` unique · `409 BRANCH_CODE_TAKEN`, `402 LIMIT_REACHED` |
| `PATCH /branches/:id` | `settings.manage` | `{version,…}` → `Branch` | code immutable |
| `DELETE /branches/:id` | `settings.manage` | → `204` (deactivate) | `409 BRANCH_HAS_ACTIVE_DEVICES` |
| `GET /staff` | `staff.manage` | → members with roles (never PIN verifiers) | |
| `POST /staff` | `staff.manage` | `{displayName,roleId,branchId?,pin}` → `201 Member` | `402 LIMIT_REACHED` |
| `POST /staff/invitations` | `staff.manage` | `{emailOrPhone,roleId,branchId?}` → `201` | `409 ALREADY_MEMBER`, `402 LIMIT_REACHED` |
| `PATCH /staff/:id` | `staff.manage` | `{version,displayName?,status?,roles?}` → `Member` | last owner cannot be removed (`409 LAST_OWNER`); cannot grant permissions you lack |
| `PUT /staff/:id/pin` | self or `staff.manage` | `{pin}` → `204` | 6 digits, not trivial |
| `DELETE /staff/:id` | `staff.manage` | → `204` (status `REMOVED`) | `409 LAST_OWNER` |
| `GET /roles`, `GET /permissions` | `staff.manage` | → lists | |
| `GET /settings`, `PUT /settings/:key` | read: member; write: `settings.manage` | `{version?,value}` → setting | `409 VERSION_CONFLICT` |
| `GET /branches/:id/settings`, `PUT /branches/:id/settings/:key` | same | same | same |
| `GET /tax-rates`, `POST /tax-rates`, `PATCH /tax-rates/:id` | read: member; write: `settings.manage` | `{name,rateBp,isInclusive,isActive}`; PATCH needs `version` | `rateBp` ≥ 0 |
| `GET /units`, `POST /units`, `PATCH /units/:id` | read: member; write: `product.manage` | `{code,nameEn,nameMy?,allowsFraction}`; PATCH needs `version` | |
| `POST /roles` | `role.manage` | `{name,permissions[]}` → `201` | known codes · `409 NAME_TAKEN` |
| `PATCH /roles/:id` | `role.manage` | `{version,name?,permissions?}` → `Role` | system roles read only (`409 SYSTEM_ROLE`) |
| `DELETE /roles/:id` | `role.manage` | → `204` | `409 ROLE_IN_USE` |

### 3.1 Setting keys (ADR-39)

Closed catalogue; unknown keys return `422 UNKNOWN_SETTING`. Effective value: branch, else organization, else default. Writes need `settings.manage`, online or by `settings.update`.

| Key | Type and range | Default | Scope |
|---|---|---|---|
| `sales.allowNegativeStock` | boolean | `true` | organization, branch |
| `sales.cashRoundingUnit` | integer ≥ 0, `0` = none | `0` | organization, branch |
| `sales.taxEnabled` | boolean | `false` | organization |
| `sales.defaultTaxRateId` | UUID or null | `null` | organization |
| `sales.discountLimit.{roleId}` | basis points 0–10000 | by role, SECURITY §3.3 | organization |
| `security.autoLockMinutes` | 1–60 | `5` | organization, branch |
| `security.offlineWarnDays` | 1–30 | `14` | organization |
| `security.offlineRestrictDays` | 7–90, not below warn | `30` | organization |
| `receipt.headerText`, `receipt.footerText` | text ≤ 500 | empty | organization, branch |
| `receipt.language` | `en` or `my` | `my` | organization, branch |

Printer width and other device preferences are local and have no key.

## 4. Devices

| Endpoint | Auth · permission | Request → Response | Validation · errors |
|---|---|---|---|
| `POST /devices` | User · `device.manage` | `{installationId,branchId,name,platform,appVersion,publicKey,replacesDeviceId?}` → `201 {deviceId,deviceCode,syncEpoch}` | P-256 JWK · `402 DEVICE_LIMIT_REACHED` · same `installationId` and key returns the existing device. `replacesDeviceId` marks the old device `REPLACED` in the same transaction and frees its slot. A `REVOKED` device stays `REVOKED` (only `replaced_by_device_id` is set), so its work still needs review |
| `GET /devices` | User · `device.manage` | → devices with sync state | |
| `PATCH /devices/:id` | User · `device.manage` | `{name}` → `Device` | |
| `POST /devices/:id/revoke` | User · `device.manage` | `{reason}` → `204` | idempotent |
| `POST /devices/:id/restore` | User · `device.manage` | `{reason}` → `204` | only from `REVOKED` · `402 DEVICE_LIMIT_REACHED`, `409 QUARANTINE_PENDING` |
| `POST /devices/:id/replace` | User · `device.manage` | `{newDeviceId}` → `204` | marks old `REPLACED` (a `REVOKED` device stays `REVOKED`), links history (when the new device already exists) |
| `POST /devices/me/heartbeat` | Device | `{appVersion,pendingCount,rejectedCount,storage:{usage,quota},deviceTime}` → `{serverTime,entitlementToken}` | |

```json
{"installationId":"0193…i1","branchId":"0193…b1","name":"Front counter","platform":"android-chrome",
 "appVersion":"1.0.0","publicKey":{"kty":"EC","crv":"P-256","x":"…","y":"…"}}
```

## 5. Catalog

`User`; writes need `product.manage` unless noted. Every write goes through the same service as sync operations and appears in the change feed.

| Endpoint | Request → Response | Validation · errors |
|---|---|---|
| `GET /products?q=&categoryId=&active=` | → list with variants | |
| `GET /products/:id` | → aggregate | |
| `POST /products` | product aggregate → `201` | ≥ 1 variant, one base unit each; returns `warnings[]` for duplicate SKU or barcode · Idempotency-Key |
| `PATCH /products/:id` | `{version,…}` → aggregate | `409 VERSION_CONFLICT` |
| `DELETE /products/:id` | → `204` soft delete | |
| `POST /products/:id/variants`, `PATCH /variants/:id`, `DELETE /variants/:id` | variant → variant | `409 LAST_VARIANT` |
| `PUT /variants/:id/prices` (price permissions, SECURITY §3.1) | `[{productUnitId,priceType,branchId,amount}]` → prices | amount ≥ 0 · `403 FORBIDDEN` |
| `POST /products/:id/images/upload-url` | `{contentType,sha256,size,actorMemberId?}` → `{url,objectKey,expiresAt}` | JPEG, PNG or WebP, ≤ 2 MB; `actorMemberId` required with a Device token · `409 IMAGE_LIMIT` (5) |
| `POST /products/:id/images` | `{objectKey,sha256,width,height,sortOrder?,actorMemberId?}` → `201` image | Attaches an uploaded file. User or Device token. Idempotent on `(productId, sha256)` · `422 UPLOAD_INVALID` |
| `GET /products/:id/images/:imageId/content` | `302` to a signed URL (5 min). User or Device | `404` |
| `DELETE /products/:id/images/:imageId` | User → `204` soft delete (online only) | `product.manage` |
| `GET /categories`, `POST /categories`, `PATCH /categories/:id`, `DELETE /categories/:id` | `{name,nameAlt?,parentId?,sortOrder?}` | `409 CATEGORY_CYCLE` |
| `POST /products/import` | CSV → `202 {jobId}` | row errors reported (post-MVP) |

### 5.1 Images (ADR-38)

The server issues `objectKey` under `org/{organizationId}/product/{productId}/` and refuses any other key on attach. It checks that the object exists, matches size and SHA-256, and really is an image, then re-encodes it; `sha256` remains the identifier of the uploaded bytes. Product aggregates carry `images:[{id,sha256,contentType,width,height,sortOrder}]`. The bucket is private.


```json
{"id":"0193…p1","name":"Drinking water","nameAlt":"သောက်ရေ","categoryId":"0193…c1","trackStock":true,
 "variants":[{"id":"0193…v1","name":"1 L","sku":"WAT-1L","baseUnitId":"0193…u1","standardCost":350,
   "units":[{"id":"…","unitId":"0193…u1","factorMilli":1000,"isBase":true}],
   "barcodes":[{"id":"…","code":"8830000000011"}],
   "prices":[{"productUnitId":"…","priceType":"RETAIL","branchId":null,"amount":500}]}]}
```

## 6. Customers and suppliers

`User`. `customer.manage` / `supplier.manage`.

| Endpoint | Request → Response | Errors |
|---|---|---|
| `GET /customers?q=`, `GET /customers/:id` | → customer with balance | |
| `POST /customers`, `PATCH /customers/:id` | `{name,phone?,note?,creditLimit?,addresses?[{id,label?,address}]}`; PATCH needs `version`; setting `creditLimit` also needs `customer.credit.manage` | `409 VERSION_CONFLICT`; duplicate phone is a warning |
| `DELETE /customers/:id` | → `204` | `409 BALANCE_NOT_ZERO` |
| `POST /customers/:id/adjustments`, `POST /suppliers/:id/adjustments` (`ledger.adjust`) | `{type:"OPENING"\|"ADJUSTMENT",amount,reason}` → `201` · Idempotency-Key | `422` |
| `GET /customers/:id/transactions` | → ledger with sales and payments | |
| `GET/POST /suppliers`, `GET/PATCH/DELETE /suppliers/:id`, `GET /suppliers/:id/transactions` | same shapes without credit limit | same |

## 7. Read endpoints for facts

`User`. Filters `branchId, from, to, cursor`. Results are limited to the branches the member may see. Payments are recorded by `customer.recordPayment` and `supplier.recordPayment` operations.

| Endpoint | Permission | Response |
|---|---|---|
| `GET /sales`, `GET /sales/:id` | `report.view` | sales with items and payments |
| `GET /returns`, `GET /returns/:id`, `GET /refunds` | `report.view` | returns, refunds |
| `GET /inventory?lowStock=true` | `report.view` | `{variantId,branchId,qtyMilli,averageCostE4}` (cost needs `report.profit`) |
| `GET /inventory/movements?variantId=` | `report.view` | ledger |
| `GET /stock-transfers` | `inventory.transfer` | transfers |
| `GET /purchases`, `GET /purchases/:id` | `purchase.manage` | purchases with receipts and payments |
| `GET /expenses` | `report.view` | expenses |
| `GET /expense-categories`, `POST /expense-categories`, `PATCH /expense-categories/:id` | `expense.manage` | `{name,nameAlt?,isActive}`; PATCH needs `version`; no delete, deactivate instead |
| `GET /cash-sessions`, `GET /cash-sessions/:id` | `report.view` | sessions with movements |

## 8. Reports

`User`; `report.view`. Parameters `from`, `to` (business dates, range ≤ 366 days), `branchId?`. Response includes `generatedAt` and `devicesPending` (devices that reported unsent work).

Profit: `revenue` = net sales − returns, excluding tax; `costOfGoods` = Σ base quantity × `unit_cost` snapshot, less restocked returns; `expenses` excludes voided.

| Endpoint | Returns |
|---|---|
| `GET /reports/sales-summary?groupBy=day\|month` | counts, gross, discounts, tax, returns, net |
| `GET /reports/sales-by?dimension=product\|category\|paymentMethod\|member` | breakdown |
| `GET /reports/inventory`, `GET /reports/low-stock` | stock and value |
| `GET /reports/profit` (`report.profit`) | `{revenue,costOfGoods,expenses,estimatedProfit}` |
| `GET /reports/dashboard?branchId=` | `{businessDate,salesTotal,salesCount,byPaymentMethod[],estimatedProfit?,lowStockCount,customerReceivable,unverifiedPayments,openCashSessions,devicesPending,openConflicts,pendingQuarantine}` (`estimatedProfit` needs `report.profit`) |
| `GET /reports/expenses`, `/reports/customer-balances`, `/reports/supplier-balances`, `/reports/cash-sessions` | as named |

```json
{"generatedAt":"2026-12-29T10:00:00Z","devicesPending":1,
 "rows":[{"date":"2026-12-28","sales":143,"gross":512300,"discounts":4200,"returns":1500,"net":506600}]}
```

## 9. Synchronization

Protocol details: SYNC_ENGINE.md. All require `Device` unless noted, and header `X-Sync-Protocol: 1`.

| Endpoint | Purpose · request → response | Errors |
|---|---|---|
| `GET /health/ping` (Public) | reachability → `204` with `Date` | |
| `POST /sync/push` | ≤ 100 operations, ≤ 512 KB (one larger operation alone, ≤ 1 MB) → per-operation results | `413 BATCH_TOO_LARGE`, `403 DEVICE_REVOKED`. Idempotent per `opId` |
| `GET /sync/pull?cursor&limit≤500` | changes | `410 CURSOR_EXPIRED`, `426 UPGRADE_REQUIRED` |
| `POST /sync/bootstrap` | → `{bootstrapId,snapshotCursor,manifest}` | |
| `GET /sync/bootstrap/:id/:entity?pageToken` | → `{items,nextPageToken}` | `410 BOOTSTRAP_EXPIRED` (24 h) |
| `POST /sync/bootstrap/:id/complete` | `{counts}` → `204` | `409 COUNT_MISMATCH` |
| `POST /sync/quarantine` (Public + device signature) | `{deviceId,nonce,signature,operations}` → `202`; stored for review, not applied | §9.2; only for `REVOKED` or `REPLACED` devices · `401 BAD_SIGNATURE`, `409 DEVICE_ACTIVE`, `413`, `429 QUARANTINE_FULL` |
| `POST /sync/recovery` (User · `device.manage`) | `{originDeviceId,operations,allowUnknownOrigin?}` → results | same idempotency. A `REVOKED` origin goes to quarantine (`QUARANTINED`). `allowUnknownOrigin` only after a server restore |
| `GET /sync/conflicts` (User · `sync.resolve`) | list | |
| `POST /sync/conflicts/:id/resolve` (User · `sync.resolve`) | `{resolution:"KEEP_SERVER"\|"APPLY_REFUSED"\|"ADJUSTED"\|"DISMISSED",note}` → conflict | `409 ALREADY_RESOLVED` |
| `GET /sync/quarantine` (User · `sync.resolve`) | pending and decided rows with envelope | |
| `POST /sync/quarantine/:id/decide`, `POST /sync/quarantine/decide-batch` (User · `sync.quarantine.decide`) | `{decision:"APPLY"\|"DISCARD",reason?}` (batch adds `ids[]`, applied in `deviceSeq` order) → per-row results | `reason` required to discard · `409 ALREADY_REVIEWED`, `409 DEPENDENCY_PENDING`; repeating the same decision is safe |

### 9.1 Push example

```json
{"batchId":"0193…ba","syncEpoch":"0193…e1","operations":[{
  "opId":"0193…o1","deviceSeq":418,"type":"sale.complete","payloadVersion":1,
  "branchId":"0193…b1","actorMemberId":"0193…m4","occurredAt":"2026-12-29T04:12:09Z",
  "payload":{
    "sale":{"id":"0193…s1","receiptNumber":"YGN1-D02-261229-0042","businessDate":"2026-12-29",
      "customerId":null,"cashSessionId":"0193…cs","priceType":"RETAIL","currencyCode":"MMK","currencyExponent":0,
      "subtotal":1000,"lineDiscountTotal":0,"orderDiscountTotal":0,"taxTotal":0,"taxAdded":0,
      "roundingAmount":0,"total":1000,"paidTotal":1000,"creditAmount":0,
      "receiptSnapshot":{"shopName":"Example Mart","cashier":"Su"}},
    "items":[{"id":"0193…si","lineNo":1,"variantId":"0193…v1","productUnitId":"0193…pu",
      "productName":"Drinking water","variantName":"1 L","unitName":"pcs","unitFactorMilli":1000,
      "qtyMilli":2000,"unitPrice":500,"unitCostE4":3500000,"grossAmount":1000,"discountAmount":0,
      "orderDiscountShare":0,"taxRateBp":0,"taxInclusive":false,"taxAmount":0,"netTotal":1000}],
    "discounts":[],
    "payments":[{"id":"0193…sp","method":"CASH","amount":1000,"tendered":5000,"changeGiven":4000,
      "verificationStatus":"NOT_REQUIRED"}],
    "movementIds":[{"saleItemId":"0193…si","movementId":"0193…mv"}],
    "cashMovementId":"0193…cm"}}]}
```

```json
{"serverTime":"2026-12-29T04:12:20Z","syncEpoch":"0193…e1",
 "results":[{"opId":"0193…o1","status":"APPLIED","serverSeq":1051,"conflicts":[]}]}
```

A state operation result also carries `record`, the current server version of the entity. Payloads for every operation type: SYNC_ENGINE.md §1.2.

`GET /sync/pull` also returns `402 PULL_PAUSED` when entitlement rules pause updates (SUBSCRIPTION_AND_PRICING.md §6); push is unaffected. A push whose `branchId` differs from the device's branch is `REJECTED`.

### 9.2 Device signatures and quarantine (ADR-37)

Signatures are ECDSA P-256 with SHA-256, encoded as base64url raw `r‖s` (the WebCrypto format). Signed messages are UTF-8 lines joined by `\n`:

```
pos-token-v1       | {deviceId} | {nonce}
pos-quarantine-v1  | {deviceId} | {nonce} | base64url(SHA-256(canonical JSON of operations))
```

(`|` marks a line break.) Canonical JSON follows RFC 8785. Request: `{deviceId,nonce,signature,operations}`, at most 100 operations or 512 KB.

The server consumes the nonce atomically (also on failure), checks purpose and expiry, verifies the signature against the stored key, then stores each operation:

| Result `status` | Meaning | Client row |
|---|---|---|
| `QUARANTINED` | Stored for review | `QUARANTINED` |
| `ALREADY_QUARANTINED` | Same `opId` and hash already stored | `QUARANTINED` |
| `ALREADY_APPLIED` | Found in `sync_operations` with the same payload hash | `ACKED` |
| `DISCARDED` | A reviewer discarded it | `QUARANTINED` |
| `MISMATCH` | Same `opId`, different content; audited, original kept | unchanged, export |
| `INVALID` | Fails schema or tenant checks | unchanged, export |

Response `202 {results:[{opId,status}]}`. A lost response is retried with a new challenge.

## 10. Subscriptions

| Endpoint | Auth · permission | Request → Response | Validation · errors |
|---|---|---|---|
| `GET /subscription/plans` | Public | → plans and entitlements | |
| `GET /subscription` | User | → `{plan,status,periodEnd,entitlements,usage}` | |
| `POST /subscription/change` | User · `subscription.manage` | `{planCode}` → subscription | downgrade is scheduled · `409 ALREADY_ON_PLAN`, `402 PAYMENT_REQUIRED` (upgrades go through a payment) |
| `PUT /subscription/retained` | User · `subscription.manage` | `{deviceIds[],memberIds[]}` → `204` | within scheduled limits; owner always retained |
| `GET /subscription/payment-instructions` | User · `subscription.manage` | → `[{method,accountName,accountNumber}]` | the platform's receiving accounts, from server configuration |
| `POST /subscription/cancel` | User · `subscription.manage` | → `cancelAtPeriodEnd:true` | idempotent |
| `POST /subscription/payments/proof-url` | User · `subscription.manage` | `{contentType,size}` → `{url,objectKey}` | image or PDF ≤ 5 MB |
| `POST /subscription/payments` | User · `subscription.manage` | `{planCode,months,method,amount,transactionRef,proofObjectKey}` → `201 PENDING_REVIEW` (`method`: `KBZPAY`, `WAVEPAY`, `BANK_TRANSFER`) | `409 DUPLICATE_REFERENCE` · Idempotency-Key |
| `GET /subscription/payments` | User · `subscription.manage` | → history | |
| `GET /platform/payments?status=` | Platform | → queue | |
| `POST /platform/payments/:id/approve` \| `reject` | Platform | `{reason?}` → payment | `409 ALREADY_REVIEWED` |

## 11. Audit

`GET /audit-logs?from&to&actorId&action` — `User`, `audit.view`. Read only.
