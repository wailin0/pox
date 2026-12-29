# Subscription and Pricing

Prices are **proposed starting prices**, stored as data (`subscription_plans`), not constants. Validate them with shop owners before launch.

## 1. Plans

| Plan | MMK / month | Devices | Staff | Branches (P) |
|---|---|---|---|---|
| Free | 0 | 1 | 1 | 1 |
| Solo | 9,900 | 1 | 1 | 1 |
| Pro | 19,900 | 3 | 3 | 1 |
| Business | 49,900 | 10 | 10 | 3 |
| Enterprise | 99,000+ | custom | custom | custom |

## 2. Entitlements (proposed)

| Key | Free | Solo | Pro | Business |
|---|---|---|---|---|
| `devices.max` | 1 | 1 | 3 | 10 |
| `staff.max` | 1 | 1 | 3 | 10 |
| `branches.max` | 1 | 1 | 1 | 3 |
| `products.max` | 200 | unlimited | unlimited | unlimited |
| `reports.cloudHistoryDays` | 30 | 365 | unlimited | unlimited |
| `reports.profit` | no | yes | yes | yes |
| `export.csv` | yes | yes | yes | yes |
| `purchasing.enabled` | no | yes | yes | yes |
| `transfers.enabled` | no | no | no | yes |

Every plan includes offline selling, sync backup and export of the owner's own data. Code asks `entitlements.has(key)` or `entitlements.limit(key)`; it never compares plan names. Enterprise uses `subscriptions.overrides`.

## 3. Lifecycle

```mermaid
stateDiagram-v2
  [*] --> TRIALING: register, 14 days of Pro
  TRIALING --> ACTIVE: payment approved
  TRIALING --> ACTIVE: trial ends, moved to Free
  ACTIVE --> GRACE: period ends unpaid
  GRACE --> ACTIVE: payment approved
  GRACE --> EXPIRED: 14 days
  EXPIRED --> ACTIVE: payment approved or switch to Free
  ACTIVE --> CANCELLED: cancel takes effect
  CANCELLED --> ACTIVE: resubscribe
```

A cancelled or expired organization can always drop to Free. Renewal extends from the previous period end if paid within grace, otherwise from the approval date. Annual billing (P): 12 months for the price of 10. Payment pending review does not start expiry consequences for 72 hours.

## 4. Manual payment verification

1. The owner picks a plan and months and sees the platform's KBZPay, WavePay or bank details (configured by the operator).
2. The owner transfers money and submits method, amount, transaction reference and a screenshot.
3. Status `PENDING_REVIEW`. The reference must be unused. `expected_amount` records price × months at submission so a later price change does not confuse review.
4. An operator **checks the money in the actual account** (a screenshot alone can be forged), then approves or rejects with a reason.
5. Approval updates the subscription in one transaction, writes audit, issues a new entitlement and notifies the owner.

No wallet or bank API is assumed. Gateway integration is a future item that needs a merchant agreement.

## 5. Upgrade, downgrade, cancellation

- **Upgrade:** immediate after approval; unused value of the current period is credited as extra days.
- **Downgrade:** takes effect at period end. The owner chooses which devices and staff stay within limits (`PUT /subscription/retained`; default: most recently active). Excess devices become **push only** (`devices.access_mode`) (their recorded work still syncs; they cannot bootstrap again or receive updates after 30 days). Excess data is kept; over `products.max`, existing products remain usable but new ones cannot be added.
- **Cancellation:** stays active until period end.

## 6. Expiry: business continuity versus entitlement

| | Local business continuity | Cloud entitlement |
|---|---|---|
| Rule | Never taken away | Enforced by the server |
| Selling, receipts, returns, cash, local reports | Continue | — |
| Upload of recorded work | — | **Always accepted** |
| Pull of changes | — | Continues 60 days after expiry, then pauses |
| New devices, staff, branches | — | Refused (`402`) |
| Cloud reports and admin | — | Free-tier view, read and export |
| Data | Never deleted | Retained; any future purge needs at least 12 months' notice and an export |

## 7. Offline entitlement token

The server issues a signed token (`ES256`) with `organizationId`, `plan`, entitlements, `issuedAt`, `validUntil` (period end + 14 days). The app embeds the public key and stores the token in `meta`.

- Valid: features follow the token.
- Past `validUntil` or missing: banner "Subscription needs checking". Premium additions (new transfers, new products over the Free limit) pause. **Selling is never blocked**, and nothing already recorded is hidden or deleted.
- Clock rollback is detected as in OFFLINE_ARCHITECTURE.md §5.

A determined user can tamper with client checks; server limits are the real enforcement. This is accepted: blocking an honest shop costs more than the leakage.

Operations that exceed an entitlement (for example a 201st product created offline on Free) are **applied and flagged** `ENTITLEMENT_EXCEEDED`, never discarded.

Expiry never clears the outbox, local records or quarantined rows. Image uploads for already recorded products are still accepted.
