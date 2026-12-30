import type { DiscountInput, PermissionCode } from '@pos/domain';
import type { Locale } from '@pos/i18n';
import type { ReceiptData } from '@pos/printing';
import type {
  PaymentMethod,
  PriceType,
  StockAdjustmentReasonCode,
  VerificationStatus,
} from '@pos/validation';

export type AppRoute =
  'pos' | 'sales' | 'catalog' | 'inventory' | 'parties' | 'finance' | 'reports' | 'settings';

export type AppSyncStatus =
  | 'ACCESS_REMOVED'
  | 'AUTH_REQUIRED'
  | 'SYNC_FAILED'
  | 'CONFLICT_DETECTED'
  | 'OFFLINE'
  | 'SYNCING'
  | 'PENDING_CHANGES'
  | 'SYNCED'
  | 'ONLINE';

export type AppOutboxStatus =
  'PENDING' | 'IN_FLIGHT' | 'ACKED' | 'BLOCKED' | 'REJECTED' | 'QUARANTINED';

export interface AppSyncSnapshot {
  readonly status: AppSyncStatus;
  readonly pendingCount: number;
  readonly rejectedCount: number;
  readonly quarantinedCount: number;
  readonly openConflictCount: number;
  readonly isSyncing: boolean;
  readonly isOnline: boolean;
  readonly lastSyncedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly pullPaused: boolean;
  readonly upgradeRequired: boolean;
  readonly accessRemoved: boolean;
  readonly authRequired: boolean;
  readonly syncEpoch: string | null;
}

export interface OutboxRowView {
  readonly opId: string;
  readonly deviceSeq: number;
  readonly type: string;
  readonly status: AppOutboxStatus;
  readonly entityId?: string;
  readonly attemptCount: number;
  readonly occurredAt: string;
  readonly lastError?: string;
  readonly resultCode?: string;
}

export interface OutboxSummaryCounts {
  readonly PENDING: number;
  readonly IN_FLIGHT: number;
  readonly BLOCKED: number;
  readonly REJECTED: number;
  readonly QUARANTINED: number;
  readonly ACKED: number;
}

export interface BootstrapProgressView {
  readonly state: 'NOT_STARTED' | 'IN_PROGRESS' | 'VERIFYING' | 'READY' | 'FAILED';
  readonly currentStep: string;
  readonly percent: number;
  readonly totalRecords: number;
  readonly downloadedRecords: number;
  readonly errorMessage?: string;
}

export interface WorkspaceMeta {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly branchCode: string;
  readonly branchAddress: string | null;
  readonly branchPhone: string | null;
  readonly branchTimeZone: string;
  readonly deviceId: string;
  readonly deviceCode: string;
  readonly currencyCode: string;
  readonly currencyExponent: number;
  readonly cashRoundingUnit: number;
  readonly receiptHeader: string | null;
  readonly receiptFooter: string | null;
  readonly isDemoMode: boolean;
}

export interface MemberSession {
  readonly memberId: string;
  readonly name: string;
  readonly roleName: string;
  readonly permissions: readonly PermissionCode[];
  readonly discountLimitBp: number;
  readonly preferredLocale?: Locale;
}

export interface LocalMemberView {
  readonly id: string;
  readonly name: string;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly roleName: string;
  readonly status: string;
  readonly permissions: readonly PermissionCode[];
  readonly discountLimitBp: number;
}

export interface FreshnessBannerState {
  readonly level: 'OK' | 'WARN' | 'RESTRICT_PRIVILEGED';
  readonly daysSinceLastSync: number;
  readonly privilegedActionsAllowed: boolean;
  readonly clockRolledBack: boolean;
  readonly entitlementExpired: boolean;
  readonly entitlementPlan: string | null;
  readonly storageWarnLevel: 'OK' | 'WARN' | 'URGENT';
  readonly storageUsagePercent: number;
}

export interface CatalogItemView {
  readonly productId: string;
  readonly variantId: string;
  readonly productUnitId: string;
  readonly unitId: string;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly productName: string;
  readonly productNameAlt: string | null;
  readonly variantName: string;
  readonly sku: string | null;
  readonly barcodes: readonly string[];
  readonly unitName: string;
  readonly unitFactorMilli: number;
  readonly retailPrice: number | null;
  readonly wholesalePrice: number | null;
  readonly standardCost: number | null;
  readonly taxRateId: string | null;
  readonly taxRateBp: number;
  readonly taxInclusive: boolean;
  readonly trackStock: boolean;
  readonly displayedStockMilli: number;
  readonly lowStockThresholdMilli: number | null;
  readonly isActive: boolean;
}

export interface CategoryView {
  readonly id: string;
  readonly name: string;
  readonly nameAlt: string | null;
  readonly parentId: string | null;
  readonly sortOrder: number;
}

export interface CartLine {
  readonly lineId: string;
  readonly variantId: string;
  readonly productUnitId: string;
  readonly productName: string;
  readonly variantName: string;
  readonly sku: string | null;
  readonly barcode: string | null;
  readonly unitName: string;
  readonly unitFactorMilli: number;
  readonly qtyMilli: number;
  readonly unitPrice: number;
  readonly unitCostE4: number | null;
  readonly lineDiscount: DiscountInput | null;
  readonly taxRateBp: number;
  readonly taxInclusive: boolean;
}

export interface HeldCart {
  readonly id: string;
  readonly saleId: string;
  readonly label: string;
  readonly savedAt: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly priceType: PriceType;
  readonly orderDiscount: DiscountInput | null;
  readonly lines: readonly CartLine[];
  readonly note: string;
}

export interface CheckoutPaymentDraft {
  readonly id: string;
  readonly method: PaymentMethod;
  readonly amount: number;
  readonly tendered?: number;
  readonly verificationStatus: VerificationStatus;
  readonly reference?: string;
}

export interface CompleteSaleInput {
  readonly saleId: string;
  readonly priceType: PriceType;
  readonly customerId: string | null;
  readonly cashSessionId: string | null;
  readonly lines: readonly CartLine[];
  readonly orderDiscount: DiscountInput | null;
  readonly payments: readonly CheckoutPaymentDraft[];
  readonly creditAmount: number;
  readonly discountApprovedBy?: string;
  readonly creditApprovedBy?: string;
  readonly note?: string;
  readonly actorMemberId: string;
  readonly actorName: string;
  readonly discountLimitBp: number;
  readonly nowMs?: number;
}

export interface CompletedSaleResult {
  readonly saleId: string;
  readonly receiptNumber: string;
  readonly alreadySaved: boolean;
  readonly receipt: ReceiptData;
  readonly changeGiven: number;
  readonly total: number;
  readonly opId: string;
}

export interface SaleHistoryRow {
  readonly id: string;
  readonly receiptNumber: string;
  readonly businessDate: string;
  readonly occurredAt: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly total: number;
  readonly paidTotal: number;
  readonly creditAmount: number;
  readonly roundingAmount: number;
  readonly returnStatus: 'NONE' | 'PARTIAL' | 'FULL';
  readonly syncBadge: 'LOCAL' | 'SYNCED' | 'ATTENTION' | 'QUARANTINED';
  readonly receipt: ReceiptData;
  readonly items: readonly SaleItemHistoryRow[];
}

export interface SaleItemHistoryRow {
  readonly id: string;
  readonly variantId: string;
  readonly productName: string;
  readonly variantName: string;
  readonly unitName: string;
  readonly unitFactorMilli: number;
  readonly qtyMilli: number;
  readonly returnedQtyMilli: number;
  readonly unitPrice: number;
  readonly netTotal: number;
  readonly taxAmount: number;
}

export interface ProcessReturnInput {
  readonly originalSaleId: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly items: readonly {
    readonly saleItemId: string;
    readonly qtyMilli: number;
    readonly restock: boolean;
  }[];
  readonly refundMethod: PaymentMethod;
  readonly verificationStatus: VerificationStatus;
  readonly reference?: string;
  readonly creditReduction: number;
  readonly cashSessionId: string | null;
  readonly approvedByMemberId?: string;
  readonly actorMemberId: string;
  readonly nowMs?: number;
}

export interface CustomerView {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly note: string | null;
  readonly creditLimit: number | null;
  readonly displayedBalance: number;
  readonly version: number;
}

export interface SupplierView {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly note: string | null;
  readonly displayedBalance: number;
  readonly version: number;
}

export interface PartyLedgerEntryView {
  readonly id: string;
  readonly type: string;
  readonly amount: number;
  readonly occurredAt: string;
  readonly businessDate: string;
  readonly reason: string | null;
  readonly unconfirmed: boolean;
}

export interface CashSessionView {
  readonly id: string;
  readonly status: 'OPEN' | 'CLOSED';
  readonly openedAt: string;
  readonly closedAt: string | null;
  readonly openingFloat: number;
  readonly expectedAmount: number;
  readonly countedAmount: number | null;
  readonly difference: number | null;
  readonly openedBy: string;
  readonly note: string | null;
}

export interface CashMovementView {
  readonly id: string;
  readonly cashSessionId: string;
  readonly type: string;
  readonly amount: number;
  readonly occurredAt: string;
  readonly note: string | null;
  readonly unconfirmed: boolean;
}

export interface StockMovementView {
  readonly id: string;
  readonly variantId: string;
  readonly productName: string;
  readonly variantName: string;
  readonly type: string;
  readonly quantityDeltaMilli: number;
  readonly occurredAt: string;
  readonly note: string | null;
  readonly unconfirmed: boolean;
}

export interface PurchaseView {
  readonly id: string;
  readonly purchaseNumber: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly status: string;
  readonly total: number;
  readonly paidTotal: number;
  readonly orderedAt: string | null;
  readonly note: string | null;
  readonly items: readonly {
    readonly id: string;
    readonly variantId: string;
    readonly productUnitId: string;
    readonly productName: string;
    readonly unitFactorMilli: number;
    readonly orderedQuantityMilli: number;
    readonly receivedQuantityMilli: number;
    readonly unitCost: number;
    readonly lineTotal: number;
  }[];
}

export interface ExpenseCategoryView {
  readonly id: string;
  readonly name: string;
  readonly nameAlt: string | null;
  readonly isActive: boolean;
}

export interface ExpenseView {
  readonly id: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly amount: number;
  readonly method: PaymentMethod;
  readonly businessDate: string;
  readonly occurredAt: string;
  readonly note: string | null;
  readonly voided: boolean;
  readonly unconfirmed: boolean;
}

export interface LocalReportSummary {
  readonly asOf: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly totalSalesCount: number;
  readonly grossSales: number;
  readonly totalDiscounts: number;
  readonly totalReturns: number;
  readonly netSales: number;
  readonly taxCollected: number;
  readonly creditIssued: number;
  readonly totalExpenses: number;
  readonly byPaymentMethod: readonly {
    readonly method: PaymentMethod;
    readonly total: number;
    readonly unverifiedTotal: number;
    readonly count: number;
  }[];
  readonly lowStockItems: readonly {
    readonly variantId: string;
    readonly productName: string;
    readonly variantName: string;
    readonly displayedStockMilli: number;
    readonly thresholdMilli: number;
  }[];
  readonly cashSessions: readonly CashSessionView[];
  readonly customerReceivablesTotal: number;
  readonly supplierPayablesTotal: number;
  readonly topCustomers: readonly CustomerView[];
}

export interface PinVerificationResult {
  readonly ok: boolean;
  readonly member?: MemberSession;
  readonly errorCode?: 'LOCKED' | 'INVALID_PIN' | 'MEMBER_INACTIVE' | 'NOT_FOUND';
  readonly remainingLockMs?: number;
  readonly failedAttempts?: number;
  readonly freshness?: FreshnessBannerState;
}

export interface StockAdjustmentInput {
  readonly reasonCode: StockAdjustmentReasonCode;
  readonly note?: string;
  readonly items: readonly {
    readonly variantId: string;
    readonly expectedQuantityMilli: number;
    readonly countedQuantityMilli: number;
  }[];
  readonly actorMemberId: string;
  readonly nowMs?: number;
}
