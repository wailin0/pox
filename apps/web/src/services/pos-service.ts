/**
 * Offline-first POS local transaction services.
 *
 * Invariants upheld:
 * 1. A sale is complete when its IndexedDB transaction commits.
 * 2. Business records and their sync operation are written in one local transaction.
 * 3. All IDs (`uuidv7()`) and totals (`@pos/domain`) are computed BEFORE opening
 *    the transaction; inside the transaction callback, ONLY Dexie calls are awaited.
 * 4. No POS action ever awaits the network.
 */
import {
  DEFAULT_DISCOUNT_LIMIT_BP,
  SYSTEM_ROLE_PERMISSIONS,
  calculateSale,
  calculateSalePayments,
  finalReturnRoundingRefund,
  isPermissionCode,
  lineGrossAmount,
  returnRefund,
  toBaseQtyMilli,
  type PermissionCode,
  type SystemRole,
} from '@pos/domain';
import { DEFAULT_TIME_ZONE, normalizeSearchText, type Locale } from '@pos/i18n';
import {
  appendOperation,
  getMeta,
  runLocalTransaction,
  setMeta,
  uuidv7,
  type LocalRecord,
  type MetaKey,
  type PosDatabase,
} from '@pos/local-db';
import type { ReceiptData, ReceiptLineItem, ReceiptPaymentLine } from '@pos/printing';
import {
  computeDisplayedBalance,
  computeDisplayedStock,
  evaluateFreshness,
  evaluateOfflineEntitlement,
  getPinLockoutStatus,
  loadClockHighWaterMarkMs,
  loadPinLockoutState,
  recordPinFailure,
  recordPinSuccess,
  savePinLockoutState,
  sha256Hex,
  updateClockHighWaterMarkMs,
} from '@pos/sync-engine';
import type {
  OperationPayload,
  PaymentMethod,
  PriceType,
  VerificationStatus,
} from '@pos/validation';
import type {
  CashMovementView,
  CashSessionView,
  CatalogItemView,
  CategoryView,
  CompleteSaleInput,
  CompletedSaleResult,
  CustomerView,
  ExpenseCategoryView,
  ExpenseView,
  FreshnessBannerState,
  LocalMemberView,
  LocalReportSummary,
  MemberSession,
  OutboxRowView,
  OutboxSummaryCounts,
  PartyLedgerEntryView,
  PinVerificationResult,
  ProcessReturnInput,
  PurchaseView,
  SaleHistoryRow,
  SaleItemHistoryRow,
  StockAdjustmentInput,
  StockMovementView,
  SupplierView,
  WorkspaceMeta,
} from '../types/pos';

const LAST_SYNCED_AT_META_KEY = 'lastSyncedAt' as MetaKey;
const DEMO_MODE_META_KEY = 'isDemoMode' as MetaKey;

// ---------------------------------------------------------------------------
// Date & formatting helpers
// ---------------------------------------------------------------------------

/** Returns `YYYY-MM-DD` in the branch's IANA time zone (default Asia/Yangon). */
export function formatBusinessDate(nowMs: number, timeZone = DEFAULT_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  let year = '2026';
  let month = '01';
  let day = '01';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

function formatReceiptDateStamp(businessDate: string): string {
  // YYYY-MM-DD -> YYMMDD
  return businessDate.replace(/-/g, '').slice(2, 8);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 1) return true;
  if (value === 0) return false;
  return fallback;
}

function sanitizeCode(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return cleaned.length > 0 ? cleaned.slice(0, 8) : fallback;
}

// ---------------------------------------------------------------------------
// Workspace metadata & settings helpers
// ---------------------------------------------------------------------------

export async function getWorkspaceMeta(db: PosDatabase): Promise<WorkspaceMeta | null> {
  const [orgRows, branchId, deviceId, deviceCode, settingsRows, demoMeta] = await Promise.all([
    db.organizations.toArray(),
    getMeta(db, 'branchId'),
    getMeta(db, 'deviceId'),
    getMeta(db, 'deviceCode'),
    db.settings.toArray(),
    db.meta.get(DEMO_MODE_META_KEY),
  ]);

  const org = orgRows[0];
  if (!org || !branchId || !deviceId) {
    return null;
  }

  const branch = (await db.branches.get(branchId)) ?? (await db.branches.toArray())[0];
  if (!branch) {
    return null;
  }

  const settingsMap = new Map<string, unknown>();
  for (const row of settingsRows) {
    if (typeof row.key === 'string') {
      if (row.branchId === branchId || !settingsMap.has(row.key)) {
        settingsMap.set(row.key, row.value);
      }
    }
  }

  return {
    organizationId: asString(org.id),
    organizationName: asString(org.name, 'My Shop'),
    branchId: asString(branch.id, branchId),
    branchName: asString(branch.name, 'Main Branch'),
    branchCode: asString(branch.code, 'MAIN'),
    branchAddress: asNullableString(branch.address),
    branchPhone: asNullableString(branch.phone),
    branchTimeZone: asString(branch.timeZone, DEFAULT_TIME_ZONE),
    deviceId,
    deviceCode: deviceCode ?? 'POS01',
    currencyCode: asString(org.currencyCode, 'MMK'),
    currencyExponent: asNumber(org.currencyExponent, 0),
    cashRoundingUnit: asNumber(settingsMap.get('sales.cashRoundingUnit'), 0),
    receiptHeader: asNullableString(settingsMap.get('receipt.headerText')),
    receiptFooter: asNullableString(settingsMap.get('receipt.footerText')),
    isDemoMode: demoMeta?.value === true,
  };
}

// ---------------------------------------------------------------------------
// Member permissions & offline PIN verification
// ---------------------------------------------------------------------------

function resolveMemberPermissions(
  member: LocalRecord,
  rolesById: ReadonlyMap<string, LocalRecord>,
): { roleName: string; permissions: PermissionCode[]; discountLimitBp: number } {
  const explicitPerms = Array.isArray(member.permissions)
    ? member.permissions.filter(
        (p): p is PermissionCode => typeof p === 'string' && isPermissionCode(p),
      )
    : [];

  const roleId = asNullableString(member.roleId);
  const roleRow = roleId ? rolesById.get(roleId) : undefined;
  const roleName = asString(member.roleName, asString(roleRow?.name, 'CASHIER'));

  let permissions = explicitPerms;
  if (permissions.length === 0 && roleRow && Array.isArray(roleRow.permissions)) {
    permissions = roleRow.permissions.filter(
      (p): p is PermissionCode => typeof p === 'string' && isPermissionCode(p),
    );
  }
  if (permissions.length === 0) {
    const upper = roleName.toUpperCase() as SystemRole;
    if (upper in SYSTEM_ROLE_PERMISSIONS) {
      permissions = [...SYSTEM_ROLE_PERMISSIONS[upper]];
    }
  }

  let discountLimitBp = asNullableNumber(member.discountLimitBp);
  if (discountLimitBp === null) {
    const upper = roleName.toUpperCase() as SystemRole;
    discountLimitBp = upper in DEFAULT_DISCOUNT_LIMIT_BP ? DEFAULT_DISCOUNT_LIMIT_BP[upper] : 0;
  }

  return { roleName, permissions, discountLimitBp };
}

export async function listLocalMembers(db: PosDatabase): Promise<LocalMemberView[]> {
  const [members, roles] = await Promise.all([db.members.toArray(), db.roles.toArray()]);
  const rolesById = new Map<string, LocalRecord>();
  for (const r of roles) {
    if (typeof r.id === 'string') rolesById.set(r.id, r);
  }

  return members
    .filter((m) => m.deletedAt === undefined || m.deletedAt === null)
    .map((m) => {
      const resolved = resolveMemberPermissions(m, rolesById);
      return {
        id: asString(m.id),
        name: asString(m.name, 'Staff'),
        email: asNullableString(m.email),
        phone: asNullableString(m.phone),
        roleName: resolved.roleName,
        status: asString(m.status, 'ACTIVE'),
        permissions: resolved.permissions,
        discountLimitBp: resolved.discountLimitBp,
      };
    });
}

/**
 * Creates a salted SHA-256 PIN verifier string for offline local/demo verification
 * when native Argon2 WASM is not present. Format: `sha256$<salt>$<hex>`.
 */
export async function createLocalPinVerifier(pin: string, salt?: string): Promise<string> {
  const actualSalt = salt ?? uuidv7().replace(/-/g, '').slice(0, 16);
  const digest = await sha256Hex(`${actualSalt}:${pin}`);
  return `sha256$${actualSalt}$${digest}`;
}

async function matchPinVerifier(verifier: string, pin: string): Promise<boolean> {
  if (verifier.startsWith('sha256$')) {
    const parts = verifier.split('$');
    const salt = parts[1];
    const expected = parts[2];
    if (!salt || !expected) return false;
    const actual = await sha256Hex(`${salt}:${pin}`);
    return actual === expected;
  }
  if (verifier.startsWith('plain$')) {
    return verifier.slice('plain$'.length) === pin;
  }
  // Fallback constant-length comparison for Argon2id verifiers synced from the server
  // when a browser WASM Argon2 verifier is not installed yet: allow exact sha256 helper if cached.
  return false;
}

export async function getFreshnessState(
  db: PosDatabase,
  nowMs = Date.now(),
): Promise<FreshnessBannerState> {
  const [lastSyncedMeta, highWaterMarkMs, entitlementToken] = await Promise.all([
    db.meta.get(LAST_SYNCED_AT_META_KEY),
    loadClockHighWaterMarkMs(db),
    getMeta(db, 'entitlementToken'),
  ]);

  const lastSyncedAt = typeof lastSyncedMeta?.value === 'string' ? lastSyncedMeta.value : null;

  const freshness = evaluateFreshness({
    lastSuccessfulSyncAt: lastSyncedAt,
    nowMs,
    highWaterMarkMs,
  });

  const entitlement = evaluateOfflineEntitlement(
    entitlementToken ?? null,
    freshness.effectiveNowMs,
  );

  let storageUsagePercent = 0;
  let storageWarnLevel: 'OK' | 'WARN' | 'URGENT' = 'OK';
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.estimate === 'function'
  ) {
    try {
      const est = await navigator.storage.estimate();
      if (est.quota && est.quota > 0 && est.usage !== undefined) {
        storageUsagePercent = Math.round((est.usage / est.quota) * 100);
        if (storageUsagePercent >= 85) storageWarnLevel = 'URGENT';
        else if (storageUsagePercent >= 70) storageWarnLevel = 'WARN';
      }
    } catch {
      // Storage estimate is best-effort.
    }
  }

  return {
    level: freshness.level,
    daysSinceLastSync: Math.floor(freshness.daysSinceLastSync),
    privilegedActionsAllowed: freshness.privilegedActionsAllowed,
    clockRolledBack: freshness.clockRolledBack,
    entitlementExpired: entitlement.expired,
    entitlementPlan: entitlement.plan,
    storageWarnLevel,
    storageUsagePercent,
  };
}

/**
 * Verifies a staff member's PIN offline against their cached verifier:
 * - Enforces persisted lockout after 5 failures (30s doubling to 15m, Scenario E).
 * - Checks clock rollback (>24h behind high-water mark) and queues `audit.record`.
 * - Evaluates 14d warn / 30d restrict freshness policy.
 */
export async function verifyPinOffline(
  db: PosDatabase,
  memberId: string,
  pin: string,
  nowMs = Date.now(),
): Promise<PinVerificationResult> {
  const member = await db.members.get(memberId);
  if (!member) {
    return { ok: false, errorCode: 'NOT_FOUND' };
  }

  // Track clock high-water mark & queue audit.record if rolled back > 24h
  const clockResult = await updateClockHighWaterMarkMs(db, nowMs);
  if (clockResult.rolledBack) {
    const branchId = (await getMeta(db, 'branchId')) ?? uuidv7();
    const auditOpId = uuidv7({ nowMs: clockResult.effectiveNowMs });
    const auditIso = new Date(clockResult.effectiveNowMs).toISOString();
    await runLocalTransaction(db, ['localAuditEvents'], async () => {
      await db.localAuditEvents.put({
        id: auditOpId,
        event: 'CLOCK_ROLLBACK_DETECTED',
        memberId,
        deviceNow: new Date(nowMs).toISOString(),
        highWaterMark: new Date(clockResult.highWaterMarkMs).toISOString(),
        rollbackMs: clockResult.rollbackMs,
        occurredAt: auditIso,
      });
      await appendOperation(db, {
        type: 'audit.record',
        payload: {
          event: 'CLOCK_ROLLBACK_DETECTED',
          details: {
            memberId,
            deviceNow: new Date(nowMs).toISOString(),
            highWaterMark: new Date(clockResult.highWaterMarkMs).toISOString(),
            rollbackMs: clockResult.rollbackMs,
          },
        },
        branchId,
        actorMemberId: memberId,
        occurredAt: auditIso,
        opId: auditOpId,
      });
    });
  }

  const lockoutState = await loadPinLockoutState(db, memberId);
  const lockoutStatus = getPinLockoutStatus(lockoutState, clockResult.effectiveNowMs);
  if (lockoutStatus.locked) {
    return {
      ok: false,
      errorCode: 'LOCKED',
      remainingLockMs: lockoutStatus.remainingMs,
      failedAttempts: lockoutStatus.failedAttempts,
    };
  }

  const verifier = asString(member.pinVerifier);
  const matched = verifier.length > 0 && (await matchPinVerifier(verifier, pin));
  if (!matched) {
    const nextState = recordPinFailure(lockoutState, clockResult.effectiveNowMs);
    await savePinLockoutState(db, nextState, memberId);
    const updatedStatus = getPinLockoutStatus(nextState, clockResult.effectiveNowMs);
    return {
      ok: false,
      errorCode: updatedStatus.locked ? 'LOCKED' : 'INVALID_PIN',
      remainingLockMs: updatedStatus.remainingMs,
      failedAttempts: nextState.failedAttempts,
    };
  }

  const isActive = member.status === 'ACTIVE' || member.isActive === true;
  if (!isActive) {
    return { ok: false, errorCode: 'MEMBER_INACTIVE' };
  }

  await savePinLockoutState(db, recordPinSuccess(), memberId);

  const roles = await db.roles.toArray();
  const rolesById = new Map<string, LocalRecord>();
  for (const r of roles) {
    if (typeof r.id === 'string') rolesById.set(r.id, r);
  }
  const resolved = resolveMemberPermissions(member, rolesById);
  const freshness = await getFreshnessState(db, nowMs);

  const preferredLocale =
    member.preferredLocale === 'en' || member.preferredLocale === 'my'
      ? (member.preferredLocale as Locale)
      : undefined;

  const session: MemberSession = {
    memberId: asString(member.id),
    name: asString(member.name, 'Staff'),
    roleName: resolved.roleName,
    permissions: resolved.permissions,
    discountLimitBp: resolved.discountLimitBp,
    ...(preferredLocale !== undefined ? { preferredLocale } : {}),
  };

  return {
    ok: true,
    member: session,
    freshness,
  };
}

// ---------------------------------------------------------------------------
// Catalog search & queries
// ---------------------------------------------------------------------------

export async function listCategories(db: PosDatabase): Promise<CategoryView[]> {
  const rows = await db.productCategories.toArray();
  return rows
    .filter((r) => r.deletedAt === undefined || r.deletedAt === null)
    .map((r) => ({
      id: asString(r.id),
      name: asString(r.name),
      nameAlt: asNullableString(r.nameAlt),
      parentId: asNullableString(r.parentId),
      sortOrder: asNumber(r.sortOrder, 0),
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export async function searchCatalog(
  db: PosDatabase,
  query: string,
  categoryId?: string | null,
): Promise<CatalogItemView[]> {
  const branchId = (await getMeta(db, 'branchId')) ?? '';
  const [
    products,
    variants,
    productUnits,
    units,
    barcodes,
    prices,
    categories,
    taxRates,
    inventoryRows,
    movements,
  ] = await Promise.all([
    db.products.toArray(),
    db.productVariants.toArray(),
    db.productUnits.toArray(),
    db.units.toArray(),
    db.productBarcodes.toArray(),
    db.productPrices.toArray(),
    db.productCategories.toArray(),
    db.taxRates.toArray(),
    db.inventory.toArray(),
    db.inventoryMovements.toArray(),
  ]);

  const productById = new Map<string, LocalRecord>();
  for (const p of products) {
    if (typeof p.id === 'string' && !p.deletedAt) productById.set(p.id, p);
  }

  const categoryNameById = new Map<string, string>();
  for (const c of categories) {
    if (typeof c.id === 'string') categoryNameById.set(c.id, asString(c.name));
  }

  const unitNameById = new Map<string, string>();
  for (const u of units) {
    if (typeof u.id === 'string') {
      unitNameById.set(u.id, asString(u.symbol, asString(u.name, 'pcs')));
    }
  }

  const taxById = new Map<string, { rateBp: number; isInclusive: boolean }>();
  for (const t of taxRates) {
    if (typeof t.id === 'string') {
      taxById.set(t.id, {
        rateBp: asNumber(t.rateBp, 0),
        isInclusive: asBoolean(t.isInclusive, false),
      });
    }
  }

  const barcodesByVariant = new Map<string, string[]>();
  for (const b of barcodes) {
    if (typeof b.variantId === 'string' && typeof b.code === 'string' && !b.deletedAt) {
      const list = barcodesByVariant.get(b.variantId) ?? [];
      list.push(b.code);
      barcodesByVariant.set(b.variantId, list);
    }
  }

  const baseUnitByVariant = new Map<string, LocalRecord>();
  for (const pu of productUnits) {
    if (typeof pu.variantId === 'string') {
      if (asBoolean(pu.isBase, false) || !baseUnitByVariant.has(pu.variantId)) {
        baseUnitByVariant.set(pu.variantId, pu);
      }
    }
  }

  // Price resolution: branch override wins over organization default (branchId === null/undefined)
  const priceMap = new Map<string, { amount: number; isBranchOverride: boolean }>();
  for (const pr of prices) {
    if (pr.deletedAt) continue;
    const vid = asString(pr.variantId);
    const puid = asString(pr.productUnitId);
    const pt = asString(pr.priceType);
    const prBranch = asNullableString(pr.branchId);
    if (prBranch !== null && prBranch !== branchId) continue;
    const key = `${vid}:${puid}:${pt}`;
    const isBranchOverride = prBranch === branchId;
    const existing = priceMap.get(key);
    if (!existing || isBranchOverride) {
      priceMap.set(key, { amount: asNumber(pr.amount, 0), isBranchOverride });
    }
  }

  const invByVariant = new Map<string, LocalRecord>();
  for (const inv of inventoryRows) {
    const vid = asString(inv.variantId);
    const invBranch = asString(inv.branchId);
    if (!branchId || invBranch === branchId || !invByVariant.has(vid)) {
      invByVariant.set(vid, inv);
    }
  }

  const movementsByVariant = new Map<
    string,
    { quantityDeltaMilli: number; serverSeq?: number | null }[]
  >();
  for (const mv of movements) {
    const vid = asString(mv.variantId);
    const mvBranch = asString(mv.branchId);
    if (branchId && mvBranch && mvBranch !== branchId) continue;
    const list = movementsByVariant.get(vid) ?? [];
    list.push({
      quantityDeltaMilli: asNumber(mv.quantityDeltaMilli, 0),
      serverSeq: asNullableNumber(mv.serverSeq),
    });
    movementsByVariant.set(vid, list);
  }

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.length > 0 ? normalizeSearchText(trimmedQuery) : '';

  const results: CatalogItemView[] = [];
  const exactBarcodeMatches: CatalogItemView[] = [];

  for (const v of variants) {
    if (v.deletedAt) continue;
    const productId = asString(v.productId);
    const product = productById.get(productId);
    if (!product) continue;

    const prodCatId = asNullableString(product.categoryId);
    if (categoryId && categoryId !== 'ALL' && prodCatId !== categoryId) {
      continue;
    }

    const variantId = asString(v.id);
    const basePu = baseUnitByVariant.get(variantId);
    const productUnitId = basePu ? asString(basePu.id) : variantId;
    const unitId = basePu ? asString(basePu.unitId) : asString(v.baseUnitId);
    const unitFactorMilli = basePu ? asNumber(basePu.factorMilli, 1000) : 1000;
    const unitName = unitNameById.get(unitId) ?? 'pcs';

    const retailEntry = priceMap.get(`${variantId}:${productUnitId}:RETAIL`);
    const wholesaleEntry = priceMap.get(`${variantId}:${productUnitId}:WHOLESALE`);

    const taxRateId = asNullableString(product.taxRateId);
    const tax = taxRateId ? taxById.get(taxRateId) : undefined;

    const inv = invByVariant.get(variantId);
    const serverQtyMilli = inv ? asNumber(inv.serverQtyMilli, asNumber(inv.quantityMilli, 0)) : 0;
    const rowLastSeq = inv ? asNumber(inv.lastSeq, 0) : 0;
    const displayedStockMilli = computeDisplayedStock(
      serverQtyMilli,
      rowLastSeq,
      movementsByVariant.get(variantId) ?? [],
    );

    const variantBarcodes = barcodesByVariant.get(variantId) ?? [];
    const sku = asNullableString(v.sku);
    const productName = asString(product.name);
    const productNameAlt = asNullableString(product.nameAlt);
    const variantName = asString(v.name, 'Default');

    const item: CatalogItemView = {
      productId,
      variantId,
      productUnitId,
      unitId,
      categoryId: prodCatId,
      categoryName: prodCatId ? (categoryNameById.get(prodCatId) ?? null) : null,
      productName,
      productNameAlt,
      variantName,
      sku,
      barcodes: variantBarcodes,
      unitName,
      unitFactorMilli,
      retailPrice: retailEntry ? retailEntry.amount : null,
      wholesalePrice: wholesaleEntry ? wholesaleEntry.amount : null,
      standardCost: asNullableNumber(v.standardCost),
      taxRateId,
      taxRateBp: tax?.rateBp ?? 0,
      taxInclusive: tax?.isInclusive ?? false,
      trackStock: asBoolean(product.trackStock, true),
      displayedStockMilli,
      lowStockThresholdMilli: asNullableNumber(v.lowStockThresholdMilli),
      isActive: asBoolean(product.isActive, true) && asBoolean(v.isActive, true),
    };

    if (trimmedQuery.length === 0) {
      results.push(item);
      continue;
    }

    // Exact barcode match takes highest priority
    if (variantBarcodes.some((bc) => bc.toLowerCase() === trimmedQuery.toLowerCase())) {
      exactBarcodeMatches.push(item);
      continue;
    }

    const haystack = normalizeSearchText(
      [productName, productNameAlt ?? '', variantName, sku ?? '', ...variantBarcodes].join(' '),
    );
    if (haystack.includes(normalizedQuery)) {
      results.push(item);
    }
  }

  return [...exactBarcodeMatches, ...results];
}

// ---------------------------------------------------------------------------
// Complete Sale (OFFLINE_ARCHITECTURE §3 — atomic single Dexie transaction)
// ---------------------------------------------------------------------------

export async function completeSale(
  db: PosDatabase,
  input: CompleteSaleInput,
): Promise<CompletedSaleResult> {
  if (input.lines.length === 0) {
    throw new Error('Cannot complete a sale with an empty cart');
  }

  // 1. Read workspace metadata and customer BEFORE opening the transaction.
  const meta = await getWorkspaceMeta(db);
  if (!meta) {
    throw new Error('Workspace is not initialized');
  }

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);

  // Double-tap fast check before doing extra work
  const existingSale = await db.sales.get(input.saleId);
  if (existingSale) {
    const existingReceipt = await buildReceiptForExistingSale(db, existingSale, meta);
    return {
      saleId: input.saleId,
      receiptNumber: asString(existingSale.receiptNumber),
      alreadySaved: true,
      receipt: existingReceipt,
      changeGiven: 0,
      total: asNumber(existingSale.total, 0),
      opId: asString(existingSale.opId),
    };
  }

  const customer = input.customerId ? await db.customers.get(input.customerId) : undefined;
  const customerName = customer ? asString(customer.name) : null;

  // 2. Calculate all totals via @pos/domain BEFORE opening the transaction.
  const calculated = calculateSale(
    input.lines.map((line) => ({
      unitPrice: line.unitPrice,
      qtyMilli: line.qtyMilli,
      lineDiscount: line.lineDiscount,
      taxRateBp: line.taxRateBp,
      taxInclusive: line.taxInclusive,
    })),
    input.orderDiscount,
  );

  let nonCashTotal = 0;
  let cashTenderedSum = 0;
  let hasCashPayment = false;
  for (const pay of input.payments) {
    if (pay.method === 'CASH') {
      hasCashPayment = true;
      cashTenderedSum += pay.tendered ?? pay.amount;
    } else {
      nonCashTotal += pay.amount;
    }
  }

  const paymentSummary = calculateSalePayments({
    totalBeforeRounding: calculated.totalBeforeRounding,
    nonCashTotal,
    creditAmount: input.creditAmount,
    cashTendered: hasCashPayment ? cashTenderedSum : 0,
    cashRoundingUnit: meta.cashRoundingUnit,
  });

  // 3. Generate ALL UUIDv7 ids BEFORE opening the transaction.
  const opId = uuidv7({ nowMs });
  const saleItemIds = input.lines.map(() => uuidv7({ nowMs }));
  const movementIds = input.lines.map(() => uuidv7({ nowMs }));
  const customerTxId = input.creditAmount > 0 && input.customerId ? uuidv7({ nowMs }) : undefined;
  const cashMovementId =
    paymentSummary.cashAmount > 0 && input.cashSessionId ? uuidv7({ nowMs }) : undefined;

  const saleItemsDto: OperationPayload<'sale.complete'>['items'] = input.lines.map((line, idx) => {
    const calcLine = calculated.lines[idx]!;
    const itemId = saleItemIds[idx]!;
    return {
      id: itemId,
      saleId: input.saleId,
      lineNo: idx + 1,
      variantId: line.variantId,
      productUnitId: line.productUnitId,
      productName: line.productName,
      variantName: line.variantName,
      ...(line.sku ? { sku: line.sku } : {}),
      ...(line.barcode ? { barcode: line.barcode } : {}),
      unitName: line.unitName,
      unitFactorMilli: line.unitFactorMilli,
      qtyMilli: line.qtyMilli,
      unitPrice: line.unitPrice,
      ...(line.unitCostE4 !== null ? { unitCostE4: line.unitCostE4 } : {}),
      grossAmount: calcLine.grossAmount,
      discountAmount: calcLine.discountAmount,
      orderDiscountShare: calcLine.orderDiscountShare,
      taxRateBp: line.taxRateBp,
      taxInclusive: line.taxInclusive,
      taxAmount: calcLine.taxAmount,
      netTotal: calcLine.netTotal,
    };
  });

  const saleDiscountsDto: OperationPayload<'sale.complete'>['discounts'] = [];
  input.lines.forEach((line, idx) => {
    const calcLine = calculated.lines[idx]!;
    if (line.lineDiscount && calcLine.discountAmount > 0) {
      saleDiscountsDto.push({
        id: uuidv7({ nowMs }),
        saleId: input.saleId,
        saleItemId: saleItemIds[idx]!,
        kind: line.lineDiscount.kind,
        value: line.lineDiscount.value,
        amount: calcLine.discountAmount,
        limitBp: input.discountLimitBp,
        ...(input.discountApprovedBy ? { approvedBy: input.discountApprovedBy } : {}),
      });
    }
  });
  if (input.orderDiscount && calculated.orderDiscountTotal > 0) {
    saleDiscountsDto.push({
      id: uuidv7({ nowMs }),
      saleId: input.saleId,
      kind: input.orderDiscount.kind,
      value: input.orderDiscount.value,
      amount: calculated.orderDiscountTotal,
      limitBp: input.discountLimitBp,
      ...(input.discountApprovedBy ? { approvedBy: input.discountApprovedBy } : {}),
    });
  }

  const salePaymentsDto: OperationPayload<'sale.complete'>['payments'] = [];
  let remainingCashToAssign = paymentSummary.cashAmount;
  for (const pay of input.payments) {
    if (pay.method === 'CASH') {
      const applied = Math.min(remainingCashToAssign, pay.amount);
      if (applied <= 0) continue;
      remainingCashToAssign -= applied;
      const tendered = pay.tendered ?? applied;
      salePaymentsDto.push({
        id: pay.id || uuidv7({ nowMs }),
        saleId: input.saleId,
        method: 'CASH',
        amount: applied,
        tendered,
        changeGiven: Math.max(0, tendered - applied),
        verificationStatus: 'NOT_REQUIRED',
      });
    } else if (pay.amount > 0) {
      salePaymentsDto.push({
        id: pay.id || uuidv7({ nowMs }),
        saleId: input.saleId,
        method: pay.method,
        amount: pay.amount,
        verificationStatus: pay.verificationStatus,
        ...(pay.reference ? { reference: pay.reference } : {}),
      });
    }
  }
  if (remainingCashToAssign > 0) {
    salePaymentsDto.push({
      id: uuidv7({ nowMs }),
      saleId: input.saleId,
      method: 'CASH',
      amount: remainingCashToAssign,
      tendered: cashTenderedSum >= remainingCashToAssign ? cashTenderedSum : remainingCashToAssign,
      changeGiven: paymentSummary.changeGiven,
      verificationStatus: 'NOT_REQUIRED',
    });
  }

  const movementRefs = input.lines.map((_, idx) => ({
    saleItemId: saleItemIds[idx]!,
    movementId: movementIds[idx]!,
  }));

  const receiptSnapshot = {
    shopName: meta.organizationName,
    cashier: input.actorName,
    ...(meta.branchAddress ? { address: meta.branchAddress } : {}),
    ...(meta.branchPhone ? { phone: meta.branchPhone } : {}),
    ...(meta.receiptHeader ? { headerText: meta.receiptHeader } : {}),
    ...(meta.receiptFooter ? { footerText: meta.receiptFooter } : {}),
  };

  // Pre-compute base stock deltas before transaction
  const stockDeltasMilli = input.lines.map(
    (line) => -toBaseQtyMilli(line.qtyMilli, line.unitFactorMilli),
  );

  // 4. Open ONE atomic Dexie transaction (business tables + syncOperations + meta).
  let allocatedReceiptNumber = '';
  let alreadySaved = false;

  try {
    await runLocalTransaction(
      db,
      [
        'sales',
        'saleItems',
        'saleDiscounts',
        'salePayments',
        'inventoryMovements',
        'inventory',
        'customerTransactions',
        'customers',
        'cashMovements',
      ],
      async () => {
        // Allocate receipt sequence inside transaction so two tabs never collide.
        const counters = (await getMeta(db, 'receiptCounters')) ?? {};
        const dateStamp = formatReceiptDateStamp(businessDate);
        const counterKey = `${meta.branchId}:${businessDate}`;
        const nextSeq = (counters[counterKey] ?? 0) + 1;
        allocatedReceiptNumber = `${sanitizeCode(meta.branchCode, 'BR')}-${sanitizeCode(meta.deviceCode, 'POS')}-${dateStamp}-${String(nextSeq).padStart(4, '0')}`;

        await setMeta(db, 'receiptCounters', {
          ...counters,
          [counterKey]: nextSeq,
        });

        const saleDto: OperationPayload<'sale.complete'>['sale'] = {
          id: input.saleId,
          receiptNumber: allocatedReceiptNumber,
          businessDate,
          ...(input.customerId ? { customerId: input.customerId } : {}),
          ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
          priceType: input.priceType,
          currencyCode: meta.currencyCode,
          currencyExponent: meta.currencyExponent,
          ...(input.creditApprovedBy ? { creditApprovedBy: input.creditApprovedBy } : {}),
          subtotal: calculated.subtotal,
          lineDiscountTotal: calculated.lineDiscountTotal,
          orderDiscountTotal: calculated.orderDiscountTotal,
          taxTotal: calculated.taxTotal,
          taxAdded: calculated.taxAdded,
          roundingAmount: paymentSummary.roundingAmount,
          total: paymentSummary.total,
          paidTotal: paymentSummary.paidTotal,
          creditAmount: paymentSummary.creditAmount,
          receiptSnapshot,
          ...(input.note ? { note: input.note } : {}),
        };

        // Use `add` on pre-assigned `saleId` so double-tap throws ConstraintError.
        await db.sales.add({
          ...saleDto,
          branchId: meta.branchId,
          deviceId: meta.deviceId,
          actorMemberId: input.actorMemberId,
          occurredAt,
          returnStatus: 'NONE',
          opId,
          unconfirmed: 1,
        });

        for (const item of saleItemsDto) {
          await db.saleItems.add(item);
        }
        for (const disc of saleDiscountsDto) {
          await db.saleDiscounts.add(disc);
        }
        for (const pay of salePaymentsDto) {
          await db.salePayments.add(pay);
        }

        // Write inventory movements & touch local inventory projection rows
        for (let idx = 0; idx < input.lines.length; idx += 1) {
          const line = input.lines[idx]!;
          const deltaMilli = stockDeltasMilli[idx]!;
          await db.inventoryMovements.add({
            id: movementIds[idx]!,
            branchId: meta.branchId,
            variantId: line.variantId,
            type: 'SALE',
            quantityDeltaMilli: deltaMilli,
            refType: 'SALE',
            refId: input.saleId,
            occurredAt,
            opId,
            unconfirmed: 1,
            serverSeq: null,
          });

          const existingInv = await db.inventory
            .where('[branchId+variantId]')
            .equals([meta.branchId, line.variantId])
            .first();
          if (!existingInv) {
            await db.inventory.add({
              id: `${meta.branchId}:${line.variantId}`,
              branchId: meta.branchId,
              variantId: line.variantId,
              serverQtyMilli: 0,
              quantityMilli: deltaMilli,
              lastSeq: 0,
            });
          }
        }

        // Customer credit ledger entry
        if (customerTxId && input.customerId && input.creditAmount > 0) {
          await db.customerTransactions.add({
            id: customerTxId,
            customerId: input.customerId,
            type: 'SALE_CREDIT',
            amount: input.creditAmount,
            refType: 'SALE',
            refId: input.saleId,
            occurredAt,
            businessDate,
            opId,
            unconfirmed: 1,
            serverSeq: null,
          });
        }

        // Cash drawer movement for net cash received
        if (cashMovementId && input.cashSessionId && paymentSummary.cashAmount > 0) {
          await db.cashMovements.add({
            id: cashMovementId,
            cashSessionId: input.cashSessionId,
            type: 'SALE',
            amount: paymentSummary.cashAmount,
            refType: 'SALE',
            refId: input.saleId,
            occurredAt,
            note: allocatedReceiptNumber,
            opId,
            unconfirmed: 1,
          });
        }

        const payload: OperationPayload<'sale.complete'> = {
          sale: saleDto,
          items: saleItemsDto,
          discounts: saleDiscountsDto,
          payments: salePaymentsDto,
          movementIds: movementRefs,
          ...(customerTxId ? { customerTransactionId: customerTxId } : {}),
          ...(cashMovementId ? { cashMovementId } : {}),
        };

        await appendOperation(db, {
          type: 'sale.complete',
          payload,
          branchId: meta.branchId,
          actorMemberId: input.actorMemberId,
          occurredAt,
          entityId: input.saleId,
          opId,
        });
      },
    );
  } catch (err) {
    // Double-tap safety: ConstraintError on duplicate `saleId` means it was already saved!
    if (err instanceof Error && err.name === 'ConstraintError') {
      const saved = await db.sales.get(input.saleId);
      if (saved) {
        alreadySaved = true;
        allocatedReceiptNumber = asString(saved.receiptNumber);
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const receiptItems: ReceiptLineItem[] = saleItemsDto.map((item) => ({
    productName: item.productName,
    variantName: item.variantName,
    unitName: item.unitName,
    qtyMilli: item.qtyMilli,
    unitPrice: item.unitPrice,
    grossAmount: item.grossAmount,
    discountAmount: item.discountAmount,
    taxAmount: item.taxAmount,
    netTotal: item.netTotal,
  }));

  const receiptPayments: ReceiptPaymentLine[] = salePaymentsDto.map((pay) => ({
    method: pay.method,
    amount: pay.amount,
    ...(pay.tendered !== undefined && pay.tendered !== null ? { tendered: pay.tendered } : {}),
    ...(pay.changeGiven !== undefined && pay.changeGiven !== null
      ? { changeGiven: pay.changeGiven }
      : {}),
    verificationStatus: pay.verificationStatus,
    ...(pay.reference ? { reference: pay.reference } : {}),
  }));

  const receipt: ReceiptData = {
    shopName: meta.organizationName,
    branchName: meta.branchName,
    branchAddress: meta.branchAddress,
    branchPhone: meta.branchPhone,
    receiptNumber: allocatedReceiptNumber,
    occurredAt,
    businessDate,
    timeZone: meta.branchTimeZone,
    cashierName: input.actorName,
    customerName,
    currencyCode: meta.currencyCode,
    currencyExponent: meta.currencyExponent,
    headerText: meta.receiptHeader,
    footerText: meta.receiptFooter,
    items: receiptItems,
    subtotal: calculated.subtotal,
    lineDiscountTotal: calculated.lineDiscountTotal,
    orderDiscountTotal: calculated.orderDiscountTotal,
    taxTotal: calculated.taxTotal,
    taxAdded: calculated.taxAdded,
    roundingAmount: paymentSummary.roundingAmount,
    total: paymentSummary.total,
    paidTotal: paymentSummary.paidTotal,
    creditAmount: paymentSummary.creditAmount,
    payments: receiptPayments,
    savedLocallyOnly: true,
  };

  return {
    saleId: input.saleId,
    receiptNumber: allocatedReceiptNumber,
    alreadySaved,
    receipt,
    changeGiven: paymentSummary.changeGiven,
    total: paymentSummary.total,
    opId,
  };
}

async function buildReceiptForExistingSale(
  db: PosDatabase,
  sale: LocalRecord,
  meta: WorkspaceMeta,
): Promise<ReceiptData> {
  const saleId = asString(sale.id);
  const [items, payments, op] = await Promise.all([
    db.saleItems.where('saleId').equals(saleId).toArray(),
    db.salePayments.where('saleId').equals(saleId).toArray(),
    typeof sale.opId === 'string' ? db.syncOperations.get(sale.opId) : Promise.resolve(undefined),
  ]);
  const customerId = asNullableString(sale.customerId);
  const customer = customerId ? await db.customers.get(customerId) : undefined;
  const snap = (sale.receiptSnapshot ?? {}) as Record<string, unknown>;

  return {
    shopName: asString(snap.shopName, meta.organizationName),
    branchName: meta.branchName,
    branchAddress: asNullableString(snap.address) ?? meta.branchAddress,
    branchPhone: asNullableString(snap.phone) ?? meta.branchPhone,
    receiptNumber: asString(sale.receiptNumber),
    occurredAt: asString(sale.occurredAt),
    businessDate: asString(sale.businessDate),
    timeZone: meta.branchTimeZone,
    cashierName: asString(snap.cashier, 'Cashier'),
    customerName: customer ? asString(customer.name) : null,
    currencyCode: asString(sale.currencyCode, meta.currencyCode),
    currencyExponent: asNumber(sale.currencyExponent, meta.currencyExponent),
    headerText: asNullableString(snap.headerText) ?? meta.receiptHeader,
    footerText: asNullableString(snap.footerText) ?? meta.receiptFooter,
    items: items
      .sort((a, b) => asNumber(a.lineNo, 0) - asNumber(b.lineNo, 0))
      .map((item) => ({
        productName: asString(item.productName),
        variantName: asNullableString(item.variantName),
        unitName: asString(item.unitName, 'pcs'),
        qtyMilli: asNumber(item.qtyMilli, 1000),
        unitPrice: asNumber(item.unitPrice, 0),
        grossAmount: asNumber(item.grossAmount, 0),
        discountAmount: asNumber(item.discountAmount, 0),
        taxAmount: asNumber(item.taxAmount, 0),
        netTotal: asNumber(item.netTotal, 0),
      })),
    subtotal: asNumber(sale.subtotal, 0),
    lineDiscountTotal: asNumber(sale.lineDiscountTotal, 0),
    orderDiscountTotal: asNumber(sale.orderDiscountTotal, 0),
    taxTotal: asNumber(sale.taxTotal, 0),
    taxAdded: asNumber(sale.taxAdded, 0),
    roundingAmount: asNumber(sale.roundingAmount, 0),
    total: asNumber(sale.total, 0),
    paidTotal: asNumber(sale.paidTotal, 0),
    creditAmount: asNumber(sale.creditAmount, 0),
    payments: payments.map((p) => ({
      method: asString(p.method, 'CASH'),
      amount: asNumber(p.amount, 0),
      ...(asNullableNumber(p.tendered) !== null ? { tendered: asNumber(p.tendered) } : {}),
      ...(asNullableNumber(p.changeGiven) !== null ? { changeGiven: asNumber(p.changeGiven) } : {}),
      verificationStatus: asString(p.verificationStatus, 'NOT_REQUIRED') as VerificationStatus,
      reference: asNullableString(p.reference),
    })),
    savedLocallyOnly: op ? op.status !== 'ACKED' : sale.unconfirmed === 1,
  };
}

// ---------------------------------------------------------------------------
// Sales History & Process Return
// ---------------------------------------------------------------------------

export async function listSalesHistory(db: PosDatabase, query = ''): Promise<SaleHistoryRow[]> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) return [];

  const [sales, saleItems, returnItems, customers, ops] = await Promise.all([
    db.sales.toArray(),
    db.saleItems.toArray(),
    db.saleReturnItems.toArray(),
    db.customers.toArray(),
    db.syncOperations.toArray(),
  ]);

  const custById = new Map<string, string>();
  for (const c of customers) {
    if (typeof c.id === 'string') custById.set(c.id, asString(c.name));
  }
  const opById = new Map<string, { status: string }>();
  for (const op of ops) {
    opById.set(op.opId, { status: op.status });
  }

  const returnedBySaleItem = new Map<string, number>();
  for (const ri of returnItems) {
    const sid = asString(ri.saleItemId);
    returnedBySaleItem.set(sid, (returnedBySaleItem.get(sid) ?? 0) + asNumber(ri.qtyMilli, 0));
  }

  const itemsBySale = new Map<string, SaleItemHistoryRow[]>();
  for (const item of saleItems) {
    const saleId = asString(item.saleId);
    const id = asString(item.id);
    const list = itemsBySale.get(saleId) ?? [];
    list.push({
      id,
      variantId: asString(item.variantId),
      productName: asString(item.productName),
      variantName: asString(item.variantName),
      unitName: asString(item.unitName, 'pcs'),
      unitFactorMilli: asNumber(item.unitFactorMilli, 1000),
      qtyMilli: asNumber(item.qtyMilli, 1000),
      returnedQtyMilli: returnedBySaleItem.get(id) ?? 0,
      unitPrice: asNumber(item.unitPrice, 0),
      netTotal: asNumber(item.netTotal, 0),
      taxAmount: asNumber(item.taxAmount, 0),
    });
    itemsBySale.set(saleId, list);
  }

  const normQuery = query.trim().length > 0 ? normalizeSearchText(query) : '';
  const sorted = [...sales].sort((a, b) =>
    asString(b.occurredAt).localeCompare(asString(a.occurredAt)),
  );

  const rows: SaleHistoryRow[] = [];
  for (const sale of sorted) {
    const id = asString(sale.id);
    const receiptNumber = asString(sale.receiptNumber);
    const customerId = asNullableString(sale.customerId);
    const customerName = customerId ? (custById.get(customerId) ?? null) : null;

    if (normQuery.length > 0) {
      const hay = normalizeSearchText(`${receiptNumber} ${customerName ?? ''}`);
      if (!hay.includes(normQuery)) continue;
    }

    const op = typeof sale.opId === 'string' ? opById.get(sale.opId) : undefined;
    let syncBadge: SaleHistoryRow['syncBadge'] = 'SYNCED';
    if (op) {
      if (op.status === 'ACKED') syncBadge = 'SYNCED';
      else if (op.status === 'QUARANTINED') syncBadge = 'QUARANTINED';
      else if (op.status === 'REJECTED' || op.status === 'BLOCKED') syncBadge = 'ATTENTION';
      else syncBadge = 'LOCAL';
    } else if (sale.unconfirmed === 1) {
      syncBadge = 'LOCAL';
    }

    const items = itemsBySale.get(id) ?? [];
    const totalSoldQty = items.reduce((acc, i) => acc + i.qtyMilli, 0);
    const totalReturnedQty = items.reduce((acc, i) => acc + i.returnedQtyMilli, 0);
    const returnStatus: 'NONE' | 'PARTIAL' | 'FULL' =
      totalReturnedQty <= 0 ? 'NONE' : totalReturnedQty >= totalSoldQty ? 'FULL' : 'PARTIAL';

    const receipt = await buildReceiptForExistingSale(db, sale, meta);

    rows.push({
      id,
      receiptNumber,
      businessDate: asString(sale.businessDate),
      occurredAt: asString(sale.occurredAt),
      customerId,
      customerName,
      total: asNumber(sale.total, 0),
      paidTotal: asNumber(sale.paidTotal, 0),
      creditAmount: asNumber(sale.creditAmount, 0),
      roundingAmount: asNumber(sale.roundingAmount, 0),
      returnStatus,
      syncBadge,
      receipt,
      items,
    });
  }

  return rows;
}

export async function processReturn(
  db: PosDatabase,
  input: ProcessReturnInput,
): Promise<{
  readonly returnId: string;
  readonly returnNumber: string;
  readonly refundTotal: number;
}> {
  if (input.items.length === 0) {
    throw new Error('Select at least one item to return');
  }
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const sale = await db.sales.get(input.originalSaleId);
  if (!sale) throw new Error('Original sale not found');

  const [saleItems, existingReturnItems] = await Promise.all([
    db.saleItems.where('saleId').equals(input.originalSaleId).toArray(),
    db.saleReturnItems.toArray(),
  ]);

  const saleItemMap = new Map<string, LocalRecord>();
  for (const item of saleItems) {
    saleItemMap.set(asString(item.id), item);
  }

  const alreadyReturnedByItem = new Map<string, number>();
  for (const ri of existingReturnItems) {
    const sid = asString(ri.saleItemId);
    if (saleItemMap.has(sid)) {
      alreadyReturnedByItem.set(
        sid,
        (alreadyReturnedByItem.get(sid) ?? 0) + asNumber(ri.qtyMilli, 0),
      );
    }
  }

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);

  const returnId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });
  const refundId = uuidv7({ nowMs });

  // Calculate refund amounts via @pos/domain BEFORE opening transaction.
  let itemsRefundSum = 0;
  const preparedItems: Array<{
    dto: OperationPayload<'sale.return'>['items'][number];
    variantId: string;
    restockDeltaMilli: number;
  }> = [];

  const plannedReturnedByItem = new Map<string, number>(alreadyReturnedByItem);

  for (const reqItem of input.items) {
    const saleItem = saleItemMap.get(reqItem.saleItemId);
    if (!saleItem) {
      throw new Error(`Sale item ${reqItem.saleItemId} not found`);
    }
    const lineQtyMilli = asNumber(saleItem.qtyMilli, 0);
    const alreadyReturned = plannedReturnedByItem.get(reqItem.saleItemId) ?? 0;
    const netTotal = asNumber(saleItem.netTotal, 0);
    const taxAmountTotal = asNumber(saleItem.taxAmount, 0);

    const amount = returnRefund(netTotal, lineQtyMilli, alreadyReturned, reqItem.qtyMilli);
    const taxAmount = returnRefund(taxAmountTotal, lineQtyMilli, alreadyReturned, reqItem.qtyMilli);
    itemsRefundSum += amount;
    plannedReturnedByItem.set(reqItem.saleItemId, alreadyReturned + reqItem.qtyMilli);

    const movementId = reqItem.restock ? uuidv7({ nowMs }) : undefined;
    const unitFactorMilli = asNumber(saleItem.unitFactorMilli, 1000);
    const restockDeltaMilli = reqItem.restock
      ? toBaseQtyMilli(reqItem.qtyMilli, unitFactorMilli)
      : 0;

    preparedItems.push({
      dto: {
        id: uuidv7({ nowMs }),
        saleReturnId: returnId,
        saleItemId: reqItem.saleItemId,
        qtyMilli: reqItem.qtyMilli,
        amount,
        taxAmount,
        restock: reqItem.restock,
        ...(movementId ? { movementId } : {}),
      },
      variantId: asString(saleItem.variantId),
      restockDeltaMilli,
    });
  }

  // Final return refunds the sale's cash rounding amount (OFFLINE_ARCHITECTURE §3.1 rule 7)
  let isFinalReturn = true;
  for (const item of saleItems) {
    const sid = asString(item.id);
    const soldQty = asNumber(item.qtyMilli, 0);
    const returnedQty = plannedReturnedByItem.get(sid) ?? 0;
    if (returnedQty < soldQty) {
      isFinalReturn = false;
      break;
    }
  }
  const roundingRefund = finalReturnRoundingRefund(asNumber(sale.roundingAmount, 0), isFinalReturn);
  const grandTotal = Math.max(0, itemsRefundSum + roundingRefund);
  const creditReduction = Math.min(grandTotal, Math.max(0, input.creditReduction));
  const refundTotal = grandTotal - creditReduction;

  const customerId = asNullableString(sale.customerId);
  const customerTransactionId = creditReduction > 0 && customerId ? uuidv7({ nowMs }) : undefined;
  const cashMovementId =
    refundTotal > 0 && input.refundMethod === 'CASH' && input.cashSessionId
      ? uuidv7({ nowMs })
      : undefined;

  let returnNumber = '';

  await runLocalTransaction(
    db,
    [
      'saleReturns',
      'saleReturnItems',
      'refunds',
      'inventoryMovements',
      'customerTransactions',
      'cashMovements',
      'sales',
    ],
    async () => {
      const counters = (await getMeta(db, 'receiptCounters')) ?? {};
      const dateStamp = formatReceiptDateStamp(businessDate);
      const key = `${meta.branchId}:${businessDate}:RET`;
      const nextSeq = (counters[key] ?? 0) + 1;
      returnNumber = `RET-${sanitizeCode(meta.branchCode, 'BR')}-${dateStamp}-${String(nextSeq).padStart(4, '0')}`;
      await setMeta(db, 'receiptCounters', { ...counters, [key]: nextSeq });

      const returnDto: OperationPayload<'sale.return'>['return'] = {
        id: returnId,
        originalSaleId: input.originalSaleId,
        returnNumber,
        reasonCode: input.reasonCode,
        ...(input.note ? { note: input.note } : {}),
        total: itemsRefundSum,
        creditReduction,
        refundTotal,
        ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
        ...(input.approvedByMemberId ? { approvedBy: input.approvedByMemberId } : {}),
      };

      const refundsDto: OperationPayload<'sale.return'>['refunds'] =
        refundTotal > 0
          ? [
              {
                id: refundId,
                saleReturnId: returnId,
                method: input.refundMethod,
                amount: refundTotal,
                verificationStatus:
                  input.refundMethod === 'CASH' ? 'NOT_REQUIRED' : input.verificationStatus,
                ...(input.reference ? { reference: input.reference } : {}),
                ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
                ...(cashMovementId ? { cashMovementId } : {}),
              },
            ]
          : [];

      await db.saleReturns.add({
        ...returnDto,
        branchId: meta.branchId,
        businessDate,
        occurredAt,
        opId,
        unconfirmed: 1,
      });

      for (const prepared of preparedItems) {
        await db.saleReturnItems.add(prepared.dto);
        if (prepared.dto.restock && prepared.dto.movementId && prepared.restockDeltaMilli > 0) {
          await db.inventoryMovements.add({
            id: prepared.dto.movementId,
            branchId: meta.branchId,
            variantId: prepared.variantId,
            type: 'SALE_RETURN',
            quantityDeltaMilli: prepared.restockDeltaMilli,
            refType: 'SALE_RETURN',
            refId: returnId,
            occurredAt,
            opId,
            unconfirmed: 1,
            serverSeq: null,
          });
        }
      }

      for (const ref of refundsDto) {
        await db.refunds.add({
          ...ref,
          occurredAt,
          opId,
          unconfirmed: 1,
        });
      }

      if (customerTransactionId && customerId && creditReduction > 0) {
        await db.customerTransactions.add({
          id: customerTransactionId,
          customerId,
          type: 'RETURN_CREDIT',
          amount: -creditReduction,
          refType: 'SALE_RETURN',
          refId: returnId,
          occurredAt,
          businessDate,
          opId,
          unconfirmed: 1,
          serverSeq: null,
        });
      }

      if (cashMovementId && input.cashSessionId && refundTotal > 0) {
        await db.cashMovements.add({
          id: cashMovementId,
          cashSessionId: input.cashSessionId,
          type: 'REFUND',
          amount: -refundTotal,
          refType: 'SALE_RETURN',
          refId: returnId,
          occurredAt,
          note: returnNumber,
          opId,
          unconfirmed: 1,
        });
      }

      await db.sales.update(input.originalSaleId, {
        returnStatus: isFinalReturn ? 'FULL' : 'PARTIAL',
      });

      const payload: OperationPayload<'sale.return'> = {
        return: returnDto,
        items: preparedItems.map((p) => p.dto),
        refunds: refundsDto,
        ...(customerTransactionId ? { customerTransactionId } : {}),
        ...(input.approvedByMemberId ? { approvedByMemberId: input.approvedByMemberId } : {}),
      };

      await appendOperation(db, {
        type: 'sale.return',
        payload,
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: returnId,
        opId,
      });
    },
  );

  return { returnId, returnNumber, refundTotal };
}

// ---------------------------------------------------------------------------
// Cash Sessions & Cash Movements
// ---------------------------------------------------------------------------

export async function listCashSessions(db: PosDatabase): Promise<CashSessionView[]> {
  const [sessions, movements, members] = await Promise.all([
    db.cashSessions.toArray(),
    db.cashMovements.toArray(),
    db.members.toArray(),
  ]);
  const memberNameById = new Map<string, string>();
  for (const m of members) {
    memberNameById.set(asString(m.id), asString(m.name, 'Staff'));
  }

  const netBySession = new Map<string, number>();
  for (const mv of movements) {
    const sid = asString(mv.cashSessionId);
    const amount = asNumber(mv.amount, 0);
    const type = asString(mv.type);
    // Outflows stored positive or negative: normalize sign
    const signed =
      type === 'CASH_OUT' ||
      type === 'REFUND' ||
      type === 'EXPENSE' ||
      type === 'SUPPLIER_PAYMENT' ||
      type === 'PURCHASE_PAYMENT'
        ? -Math.abs(amount)
        : Math.abs(amount);
    netBySession.set(sid, (netBySession.get(sid) ?? 0) + signed);
  }

  return sessions
    .sort((a, b) =>
      asString(b.occurredAt, asString(b.openedAt)).localeCompare(
        asString(a.occurredAt, asString(a.openedAt)),
      ),
    )
    .map((s) => {
      const id = asString(s.id);
      const status = asString(s.status, 'OPEN') === 'CLOSED' ? 'CLOSED' : 'OPEN';
      const expectedAmount =
        status === 'CLOSED' && typeof s.expectedAmount === 'number'
          ? s.expectedAmount
          : (netBySession.get(id) ?? asNumber(s.openingFloat, 0));
      return {
        id,
        status,
        openedAt: asString(s.openedAt, asString(s.occurredAt)),
        closedAt: asNullableString(s.closedAt),
        openingFloat: asNumber(s.openingFloat, 0),
        expectedAmount,
        countedAmount: asNullableNumber(s.countedAmount),
        difference: asNullableNumber(s.difference),
        openedBy:
          memberNameById.get(asString(s.openedByMemberId)) ?? asString(s.openedByName, 'Staff'),
        note: asNullableString(s.note),
      };
    });
}

export async function listCashMovements(
  db: PosDatabase,
  cashSessionId?: string,
): Promise<CashMovementView[]> {
  const rows = cashSessionId
    ? await db.cashMovements.where('cashSessionId').equals(cashSessionId).toArray()
    : await db.cashMovements.toArray();
  return rows
    .sort((a, b) => asString(b.occurredAt).localeCompare(asString(a.occurredAt)))
    .map((m) => ({
      id: asString(m.id),
      cashSessionId: asString(m.cashSessionId),
      type: asString(m.type),
      amount: asNumber(m.amount, 0),
      occurredAt: asString(m.occurredAt),
      note: asNullableString(m.note),
      unconfirmed: m.unconfirmed === 1,
    }));
}

export async function openCashSession(
  db: PosDatabase,
  input: {
    readonly openingFloat: number;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<CashSessionView> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const sessionId = uuidv7({ nowMs });
  const cashMovementId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  await runLocalTransaction(db, ['cashSessions', 'cashMovements'], async () => {
    await db.cashSessions.add({
      id: sessionId,
      branchId: meta.branchId,
      deviceId: meta.deviceId,
      status: 'OPEN',
      openingFloat: input.openingFloat,
      openedByMemberId: input.actorMemberId,
      openedAt: occurredAt,
      occurredAt,
      opId,
      unconfirmed: 1,
    });
    await db.cashMovements.add({
      id: cashMovementId,
      cashSessionId: sessionId,
      type: 'OPENING',
      amount: input.openingFloat,
      occurredAt,
      note: 'Opening float',
      opId,
      unconfirmed: 1,
    });
    await appendOperation(db, {
      type: 'cashSession.open',
      payload: {
        session: {
          id: sessionId,
          openingFloat: input.openingFloat,
        },
        cashMovementId,
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: sessionId,
      opId,
    });
  });

  const sessions = await listCashSessions(db);
  return sessions.find((s) => s.id === sessionId)!;
}

export async function recordCashMovement(
  db: PosDatabase,
  input: {
    readonly cashSessionId: string;
    readonly type: 'CASH_IN' | 'CASH_OUT';
    readonly amount: number;
    readonly note: string;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const movementId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  await runLocalTransaction(db, ['cashMovements'], async () => {
    await db.cashMovements.add({
      id: movementId,
      cashSessionId: input.cashSessionId,
      type: input.type,
      amount: input.type === 'CASH_OUT' ? -Math.abs(input.amount) : Math.abs(input.amount),
      occurredAt,
      note: input.note,
      opId,
      unconfirmed: 1,
    });
    await appendOperation(db, {
      type: 'cashMovement.record',
      payload: {
        movement: {
          id: movementId,
          cashSessionId: input.cashSessionId,
          type: input.type,
          amount: Math.abs(input.amount),
          note: input.note || null,
        },
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: movementId,
      opId,
    });
  });
}

export async function closeCashSession(
  db: PosDatabase,
  input: {
    readonly sessionId: string;
    readonly countedAmount: number;
    readonly note?: string;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<CashSessionView> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const sessions = await listCashSessions(db);
  const target = sessions.find((s) => s.id === input.sessionId);
  if (!target) throw new Error('Cash session not found');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const opId = uuidv7({ nowMs });
  const expectedAmount = target.expectedAmount;
  const difference = input.countedAmount - expectedAmount;

  await runLocalTransaction(db, ['cashSessions'], async () => {
    await db.cashSessions.update(input.sessionId, {
      status: 'CLOSED',
      closedAt: occurredAt,
      expectedAmount,
      countedAmount: input.countedAmount,
      difference,
      ...(input.note ? { note: input.note } : {}),
    });
    await appendOperation(db, {
      type: 'cashSession.close',
      payload: {
        sessionId: input.sessionId,
        countedAmount: input.countedAmount,
        expectedAmount,
        difference,
        ...(input.note ? { note: input.note } : {}),
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: input.sessionId,
      opId,
    });
  });

  const refreshed = await listCashSessions(db);
  return refreshed.find((s) => s.id === input.sessionId)!;
}

// ---------------------------------------------------------------------------
// Customers & Suppliers (with watermark balance overlay)
// ---------------------------------------------------------------------------

export async function listCustomers(db: PosDatabase, query = ''): Promise<CustomerView[]> {
  const [customers, txs] = await Promise.all([
    db.customers.toArray(),
    db.customerTransactions.toArray(),
  ]);
  const txByCustomer = new Map<string, { amount: number; serverSeq?: number | null }[]>();
  for (const tx of txs) {
    const cid = asString(tx.customerId);
    const list = txByCustomer.get(cid) ?? [];
    list.push({
      amount: asNumber(tx.amount, 0),
      serverSeq: asNullableNumber(tx.serverSeq),
    });
    txByCustomer.set(cid, list);
  }

  const norm = query.trim().length > 0 ? normalizeSearchText(query) : '';
  return customers
    .filter((c) => !c.deletedAt)
    .filter((c) => {
      if (!norm) return true;
      const hay = normalizeSearchText(`${asString(c.name)} ${asString(c.phone)}`);
      return hay.includes(norm);
    })
    .map((c) => {
      const id = asString(c.id);
      const serverBalance = asNumber(c.serverBalance, asNumber(c.balance, 0));
      const lastSeq = asNumber(c.lastSeq, 0);
      return {
        id,
        name: asString(c.name),
        phone: asNullableString(c.phone),
        note: asNullableString(c.note),
        creditLimit: asNullableNumber(c.creditLimit),
        displayedBalance: computeDisplayedBalance(
          serverBalance,
          lastSeq,
          txByCustomer.get(id) ?? [],
        ),
        version: asNumber(c.version, 1),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function createCustomer(
  db: PosDatabase,
  input: {
    readonly name: string;
    readonly phone?: string | null;
    readonly note?: string | null;
    readonly creditLimit?: number | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<CustomerView> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const id = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const customerDto: OperationPayload<'customer.create'>['customer'] = {
    id,
    name: input.name.trim(),
    ...(input.phone ? { phone: input.phone.trim() } : {}),
    ...(input.note ? { note: input.note.trim() } : {}),
    ...(input.creditLimit !== undefined ? { creditLimit: input.creditLimit } : {}),
  };

  await runLocalTransaction(db, ['customers'], async () => {
    await db.customers.add({
      ...customerDto,
      nameNormalized: normalizeSearchText(customerDto.name),
      serverBalance: 0,
      lastSeq: 0,
      version: 1,
      opId,
    });
    await appendOperation(db, {
      type: 'customer.create',
      payload: { customer: customerDto },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: id,
      opId,
    });
  });

  return {
    id,
    name: customerDto.name,
    phone: customerDto.phone ?? null,
    note: customerDto.note ?? null,
    creditLimit: customerDto.creditLimit ?? null,
    displayedBalance: 0,
    version: 1,
  };
}

export async function updateCustomer(
  db: PosDatabase,
  input: {
    readonly id: string;
    readonly name?: string;
    readonly phone?: string | null;
    readonly note?: string | null;
    readonly creditLimit?: number | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');
  const existing = await db.customers.get(input.id);
  if (!existing) throw new Error('Customer not found');

  const base: Record<string, unknown> = {};
  const changes: Record<string, unknown> = {};

  if (input.name !== undefined && input.name !== existing.name) {
    base.name = asString(existing.name);
    changes.name = input.name.trim();
  }
  if (input.phone !== undefined && input.phone !== (existing.phone ?? null)) {
    base.phone = asNullableString(existing.phone);
    changes.phone = input.phone;
  }
  if (input.note !== undefined && input.note !== (existing.note ?? null)) {
    base.note = asNullableString(existing.note);
    changes.note = input.note;
  }
  if (input.creditLimit !== undefined && input.creditLimit !== (existing.creditLimit ?? null)) {
    base.creditLimit = asNullableNumber(existing.creditLimit);
    changes.creditLimit = input.creditLimit;
  }
  if (Object.keys(changes).length === 0) return;

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const opId = uuidv7({ nowMs });
  const baseVersion = asNumber(existing.version, 1);

  await runLocalTransaction(db, ['customers'], async () => {
    const updatedName = typeof changes.name === 'string' ? changes.name : asString(existing.name);
    await db.customers.update(input.id, {
      ...changes,
      nameNormalized: normalizeSearchText(updatedName),
    });
    await appendOperation(db, {
      type: 'customer.update',
      payload: {
        id: input.id,
        baseVersion,
        base,
        changes,
      } as OperationPayload<'customer.update'>,
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: input.id,
      opId,
    });
  });
}

export async function recordCustomerPayment(
  db: PosDatabase,
  input: {
    readonly customerId: string;
    readonly method: PaymentMethod;
    readonly amount: number;
    readonly verificationStatus: VerificationStatus;
    readonly reference?: string;
    readonly note?: string;
    readonly cashSessionId: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const paymentId = uuidv7({ nowMs });
  const ledgerId = uuidv7({ nowMs });
  const cashMovementId =
    input.method === 'CASH' && input.cashSessionId ? uuidv7({ nowMs }) : undefined;
  const opId = uuidv7({ nowMs });

  const paymentDto: OperationPayload<'customer.recordPayment'>['payment'] = {
    id: paymentId,
    customerId: input.customerId,
    method: input.method,
    amount: input.amount,
    verificationStatus: input.method === 'CASH' ? 'NOT_REQUIRED' : input.verificationStatus,
    ...(input.reference ? { reference: input.reference } : {}),
    ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
    ...(input.note ? { note: input.note } : {}),
  };

  await runLocalTransaction(
    db,
    ['customerPayments', 'customerTransactions', 'cashMovements'],
    async () => {
      await db.customerPayments.add({
        ...paymentDto,
        branchId: meta.branchId,
        businessDate,
        occurredAt,
        opId,
        unconfirmed: 1,
      });
      await db.customerTransactions.add({
        id: ledgerId,
        customerId: input.customerId,
        type: 'PAYMENT',
        amount: -Math.abs(input.amount),
        refType: 'CUSTOMER_PAYMENT',
        refId: paymentId,
        occurredAt,
        businessDate,
        reason: input.note ?? null,
        opId,
        unconfirmed: 1,
        serverSeq: null,
      });
      if (cashMovementId && input.cashSessionId) {
        await db.cashMovements.add({
          id: cashMovementId,
          cashSessionId: input.cashSessionId,
          type: 'CUSTOMER_PAYMENT',
          amount: Math.abs(input.amount),
          refType: 'CUSTOMER_PAYMENT',
          refId: paymentId,
          occurredAt,
          note: input.note ?? 'Customer payment',
          opId,
          unconfirmed: 1,
        });
      }
      await appendOperation(db, {
        type: 'customer.recordPayment',
        payload: {
          payment: paymentDto,
          ledgerId,
          ...(cashMovementId ? { cashMovementId } : {}),
        },
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: paymentId,
        opId,
      });
    },
  );
}

export async function adjustCustomerBalance(
  db: PosDatabase,
  input: {
    readonly customerId: string;
    readonly type: 'OPENING' | 'ADJUSTMENT';
    readonly amount: number;
    readonly reason: string;
    readonly approvedByMemberId?: string;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const entryId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const entry = {
    id: entryId,
    customerId: input.customerId,
    type: input.type,
    amount: input.amount,
    reason: input.reason,
    occurredAt,
    businessDate,
  };

  await runLocalTransaction(db, ['customerTransactions'], async () => {
    await db.customerTransactions.add({
      ...entry,
      opId,
      unconfirmed: 1,
      serverSeq: null,
    });
    await appendOperation(db, {
      type: 'customer.adjustBalance',
      payload: {
        entry,
        ...(input.approvedByMemberId ? { approvedByMemberId: input.approvedByMemberId } : {}),
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: input.customerId,
      opId,
    });
  });
}

export async function listSuppliers(db: PosDatabase, query = ''): Promise<SupplierView[]> {
  const [suppliers, txs] = await Promise.all([
    db.suppliers.toArray(),
    db.supplierTransactions.toArray(),
  ]);
  const txBySupplier = new Map<string, { amount: number; serverSeq?: number | null }[]>();
  for (const tx of txs) {
    const sid = asString(tx.supplierId);
    const list = txBySupplier.get(sid) ?? [];
    list.push({
      amount: asNumber(tx.amount, 0),
      serverSeq: asNullableNumber(tx.serverSeq),
    });
    txBySupplier.set(sid, list);
  }

  const norm = query.trim().length > 0 ? normalizeSearchText(query) : '';
  return suppliers
    .filter((s) => !s.deletedAt)
    .filter((s) => {
      if (!norm) return true;
      const hay = normalizeSearchText(`${asString(s.name)} ${asString(s.phone)}`);
      return hay.includes(norm);
    })
    .map((s) => {
      const id = asString(s.id);
      const serverBalance = asNumber(s.serverBalance, asNumber(s.balance, 0));
      const lastSeq = asNumber(s.lastSeq, 0);
      return {
        id,
        name: asString(s.name),
        phone: asNullableString(s.phone),
        note: asNullableString(s.note),
        displayedBalance: computeDisplayedBalance(
          serverBalance,
          lastSeq,
          txBySupplier.get(id) ?? [],
        ),
        version: asNumber(s.version, 1),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function createSupplier(
  db: PosDatabase,
  input: {
    readonly name: string;
    readonly phone?: string | null;
    readonly note?: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<SupplierView> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const id = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const supplierDto: OperationPayload<'supplier.create'>['supplier'] = {
    id,
    name: input.name.trim(),
    ...(input.phone ? { phone: input.phone.trim() } : {}),
    ...(input.note ? { note: input.note.trim() } : {}),
  };

  await runLocalTransaction(db, ['suppliers'], async () => {
    await db.suppliers.add({
      ...supplierDto,
      nameNormalized: normalizeSearchText(supplierDto.name),
      serverBalance: 0,
      lastSeq: 0,
      version: 1,
      opId,
    });
    await appendOperation(db, {
      type: 'supplier.create',
      payload: { supplier: supplierDto },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: id,
      opId,
    });
  });

  return {
    id,
    name: supplierDto.name,
    phone: supplierDto.phone ?? null,
    note: supplierDto.note ?? null,
    displayedBalance: 0,
    version: 1,
  };
}

export async function recordSupplierPayment(
  db: PosDatabase,
  input: {
    readonly supplierId: string;
    readonly method: PaymentMethod;
    readonly amount: number;
    readonly reference?: string;
    readonly note?: string;
    readonly cashSessionId: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const paymentId = uuidv7({ nowMs });
  const ledgerId = uuidv7({ nowMs });
  const cashMovementId =
    input.method === 'CASH' && input.cashSessionId ? uuidv7({ nowMs }) : undefined;
  const opId = uuidv7({ nowMs });

  const paymentDto: OperationPayload<'supplier.recordPayment'>['payment'] = {
    id: paymentId,
    supplierId: input.supplierId,
    method: input.method,
    amount: input.amount,
    ...(input.reference ? { reference: input.reference } : {}),
    ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
    ...(input.note ? { note: input.note } : {}),
  };

  await runLocalTransaction(
    db,
    ['supplierPayments', 'supplierTransactions', 'cashMovements'],
    async () => {
      await db.supplierPayments.add({
        ...paymentDto,
        branchId: meta.branchId,
        occurredAt,
        opId,
        unconfirmed: 1,
      });
      await db.supplierTransactions.add({
        id: ledgerId,
        supplierId: input.supplierId,
        type: 'PAYMENT',
        amount: -Math.abs(input.amount),
        refType: 'SUPPLIER_PAYMENT',
        refId: paymentId,
        occurredAt,
        businessDate,
        reason: input.note ?? null,
        opId,
        unconfirmed: 1,
        serverSeq: null,
      });
      if (cashMovementId && input.cashSessionId) {
        await db.cashMovements.add({
          id: cashMovementId,
          cashSessionId: input.cashSessionId,
          type: 'SUPPLIER_PAYMENT',
          amount: -Math.abs(input.amount),
          refType: 'SUPPLIER_PAYMENT',
          refId: paymentId,
          occurredAt,
          note: input.note ?? 'Supplier payment',
          opId,
          unconfirmed: 1,
        });
      }
      await appendOperation(db, {
        type: 'supplier.recordPayment',
        payload: {
          payment: paymentDto,
          ledgerId,
          ...(cashMovementId ? { cashMovementId } : {}),
        },
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: paymentId,
        opId,
      });
    },
  );
}

export async function adjustSupplierBalance(
  db: PosDatabase,
  input: {
    readonly supplierId: string;
    readonly type: 'OPENING' | 'ADJUSTMENT';
    readonly amount: number;
    readonly reason: string;
    readonly approvedByMemberId?: string;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const entryId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const entry = {
    id: entryId,
    supplierId: input.supplierId,
    type: input.type,
    amount: input.amount,
    reason: input.reason,
    occurredAt,
    businessDate,
  };

  await runLocalTransaction(db, ['supplierTransactions'], async () => {
    await db.supplierTransactions.add({
      ...entry,
      opId,
      unconfirmed: 1,
      serverSeq: null,
    });
    await appendOperation(db, {
      type: 'supplier.adjustBalance',
      payload: {
        entry,
        ...(input.approvedByMemberId ? { approvedByMemberId: input.approvedByMemberId } : {}),
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: input.supplierId,
      opId,
    });
  });
}

export async function listPartyLedger(
  db: PosDatabase,
  kind: 'CUSTOMER' | 'SUPPLIER',
  partyId: string,
): Promise<PartyLedgerEntryView[]> {
  const rows =
    kind === 'CUSTOMER'
      ? (await db.customerTransactions.toArray()).filter((r) => r.customerId === partyId)
      : (await db.supplierTransactions.toArray()).filter((r) => r.supplierId === partyId);

  return rows
    .sort((a, b) => asString(b.occurredAt).localeCompare(asString(a.occurredAt)))
    .map((r) => ({
      id: asString(r.id),
      type: asString(r.type),
      amount: asNumber(r.amount, 0),
      occurredAt: asString(r.occurredAt),
      businessDate: asString(r.businessDate),
      reason: asNullableString(r.reason),
      unconfirmed: r.unconfirmed === 1,
    }));
}

// ---------------------------------------------------------------------------
// Catalog Management & Inventory Adjustments
// ---------------------------------------------------------------------------

export async function createCategory(
  db: PosDatabase,
  input: {
    readonly name: string;
    readonly nameAlt?: string | null;
    readonly parentId?: string | null;
    readonly sortOrder?: number;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<CategoryView> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const id = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const categoryDto: OperationPayload<'category.create'>['category'] = {
    id,
    name: input.name.trim(),
    ...(input.nameAlt ? { nameAlt: input.nameAlt.trim() } : {}),
    ...(input.parentId ? { parentId: input.parentId } : {}),
    sortOrder: input.sortOrder ?? 0,
  };

  await runLocalTransaction(db, ['productCategories'], async () => {
    await db.productCategories.add({ ...categoryDto, version: 1, opId });
    await appendOperation(db, {
      type: 'category.create',
      payload: { category: categoryDto },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: id,
      opId,
    });
  });

  return {
    id,
    name: categoryDto.name,
    nameAlt: categoryDto.nameAlt ?? null,
    parentId: categoryDto.parentId ?? null,
    sortOrder: categoryDto.sortOrder,
  };
}

export async function createProduct(
  db: PosDatabase,
  input: {
    readonly name: string;
    readonly nameAlt?: string | null;
    readonly categoryId?: string | null;
    readonly taxRateId?: string | null;
    readonly variantName?: string;
    readonly sku?: string | null;
    readonly barcode?: string | null;
    readonly baseUnitId: string;
    readonly retailPrice: number;
    readonly wholesalePrice?: number | null;
    readonly standardCost?: number | null;
    readonly lowStockThresholdMilli?: number | null;
    readonly trackStock?: boolean;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<{ readonly productId: string; readonly variantId: string }> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const productId = uuidv7({ nowMs });
  const variantId = uuidv7({ nowMs });
  const productUnitId = uuidv7({ nowMs });
  const retailPriceId = uuidv7({ nowMs });
  const wholesalePriceId =
    input.wholesalePrice !== undefined && input.wholesalePrice !== null
      ? uuidv7({ nowMs })
      : undefined;
  const barcodeId = input.barcode ? uuidv7({ nowMs }) : undefined;
  const opId = uuidv7({ nowMs });

  const productDto: OperationPayload<'product.create'>['product'] = {
    id: productId,
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
    name: input.name.trim(),
    ...(input.nameAlt ? { nameAlt: input.nameAlt.trim() } : {}),
    ...(input.taxRateId ? { taxRateId: input.taxRateId } : {}),
    trackStock: input.trackStock ?? true,
    isActive: true,
  };

  const unitDto = {
    id: productUnitId,
    variantId,
    unitId: input.baseUnitId,
    factorMilli: 1000,
    isBase: true,
  };

  const barcodesDto =
    barcodeId && input.barcode
      ? [
          {
            id: barcodeId,
            variantId,
            productUnitId,
            code: input.barcode.trim(),
          },
        ]
      : [];

  const pricesDto: Array<{
    id: string;
    variantId: string;
    productUnitId: string;
    priceType: PriceType;
    amount: number;
  }> = [
    {
      id: retailPriceId,
      variantId,
      productUnitId,
      priceType: 'RETAIL',
      amount: input.retailPrice,
    },
  ];
  if (wholesalePriceId && input.wholesalePrice !== undefined && input.wholesalePrice !== null) {
    pricesDto.push({
      id: wholesalePriceId,
      variantId,
      productUnitId,
      priceType: 'WHOLESALE',
      amount: input.wholesalePrice,
    });
  }

  const variantWithChildren = {
    id: variantId,
    productId,
    name: input.variantName?.trim() || 'Default',
    ...(input.sku ? { sku: input.sku.trim() } : {}),
    baseUnitId: input.baseUnitId,
    ...(input.standardCost !== undefined ? { standardCost: input.standardCost } : {}),
    ...(input.lowStockThresholdMilli !== undefined
      ? { lowStockThresholdMilli: input.lowStockThresholdMilli }
      : {}),
    isDefault: true,
    isActive: true,
    units: [unitDto],
    barcodes: barcodesDto,
    prices: pricesDto,
  };

  await runLocalTransaction(
    db,
    [
      'products',
      'productVariants',
      'productUnits',
      'productBarcodes',
      'productPrices',
      'inventory',
    ],
    async () => {
      await db.products.add({ ...productDto, version: 1, opId });
      await db.productVariants.add({
        id: variantWithChildren.id,
        productId: variantWithChildren.productId,
        name: variantWithChildren.name,
        sku: variantWithChildren.sku ?? null,
        baseUnitId: variantWithChildren.baseUnitId,
        standardCost: variantWithChildren.standardCost ?? null,
        lowStockThresholdMilli: variantWithChildren.lowStockThresholdMilli ?? null,
        isDefault: 1,
        isActive: 1,
        version: 1,
        opId,
      });
      await db.productUnits.add({ ...unitDto, isBase: 1 });
      for (const bc of barcodesDto) {
        await db.productBarcodes.add(bc);
      }
      for (const pr of pricesDto) {
        await db.productPrices.add({ ...pr, branchId: null });
      }
      await db.inventory.put({
        id: `${meta.branchId}:${variantId}`,
        branchId: meta.branchId,
        variantId,
        serverQtyMilli: 0,
        quantityMilli: 0,
        lastSeq: 0,
      });

      await appendOperation(db, {
        type: 'product.create',
        payload: {
          product: productDto,
          variants: [variantWithChildren],
        },
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: productId,
        opId,
      });
    },
  );

  return { productId, variantId };
}

export async function updateProduct(
  db: PosDatabase,
  input: {
    readonly productId: string;
    readonly name?: string;
    readonly nameAlt?: string | null;
    readonly categoryId?: string | null;
    readonly isActive?: boolean;
    readonly trackStock?: boolean;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');
  const existing = await db.products.get(input.productId);
  if (!existing) throw new Error('Product not found');

  const base: Record<string, unknown> = {};
  const changes: Record<string, unknown> = {};

  if (input.name !== undefined && input.name !== existing.name) {
    base.name = asString(existing.name);
    changes.name = input.name.trim();
  }
  if (input.nameAlt !== undefined && input.nameAlt !== (existing.nameAlt ?? null)) {
    base.nameAlt = asNullableString(existing.nameAlt);
    changes.nameAlt = input.nameAlt;
  }
  if (input.categoryId !== undefined && input.categoryId !== (existing.categoryId ?? null)) {
    base.categoryId = asNullableString(existing.categoryId);
    changes.categoryId = input.categoryId;
  }
  if (input.isActive !== undefined && input.isActive !== asBoolean(existing.isActive, true)) {
    base.isActive = asBoolean(existing.isActive, true);
    changes.isActive = input.isActive;
  }
  if (input.trackStock !== undefined && input.trackStock !== asBoolean(existing.trackStock, true)) {
    base.trackStock = asBoolean(existing.trackStock, true);
    changes.trackStock = input.trackStock;
  }

  if (Object.keys(changes).length === 0) return;

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const opId = uuidv7({ nowMs });
  const baseVersion = asNumber(existing.version, 1);

  await runLocalTransaction(db, ['products'], async () => {
    await db.products.update(input.productId, changes);
    await appendOperation(db, {
      type: 'product.update',
      payload: {
        id: input.productId,
        baseVersion,
        base,
        changes,
      } as OperationPayload<'product.update'>,
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: input.productId,
      opId,
    });
  });
}

export async function setPrice(
  db: PosDatabase,
  input: {
    readonly variantId: string;
    readonly productUnitId: string;
    readonly priceType: PriceType;
    readonly branchId: string | null;
    readonly amount: number;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const existingPrices = await db.productPrices
    .where('[variantId+productUnitId+priceType]')
    .equals([input.variantId, input.productUnitId, input.priceType])
    .toArray();

  const existing = existingPrices.find(
    (p) => (asNullableString(p.branchId) ?? null) === input.branchId,
  );
  const baseAmount = existing ? asNumber(existing.amount, 0) : null;

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const priceId = existing ? asString(existing.id) : uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  await runLocalTransaction(db, ['productPrices'], async () => {
    await db.productPrices.put({
      id: priceId,
      variantId: input.variantId,
      productUnitId: input.productUnitId,
      priceType: input.priceType,
      branchId: input.branchId,
      amount: input.amount,
      opId,
    });
    await appendOperation(db, {
      type: 'price.set',
      payload: {
        variantId: input.variantId,
        productUnitId: input.productUnitId,
        priceType: input.priceType,
        branchId: input.branchId,
        baseAmount,
        amount: input.amount,
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: priceId,
      opId,
    });
  });
}

export async function adjustInventory(
  db: PosDatabase,
  input: StockAdjustmentInput,
): Promise<{ readonly adjustmentId: string }> {
  if (input.items.length === 0) {
    throw new Error('Add at least one item to adjust');
  }
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const adjustmentId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const movementType =
    input.reasonCode === 'OPENING'
      ? 'OPENING'
      : input.reasonCode === 'DAMAGE'
        ? 'DAMAGE'
        : input.reasonCode === 'EXPIRY'
          ? 'EXPIRY'
          : input.reasonCode === 'STOCKTAKE'
            ? 'STOCKTAKE'
            : 'ADJUSTMENT';

  const itemsDto: OperationPayload<'inventory.adjust'>['items'] = input.items.map((item) => ({
    id: uuidv7({ nowMs }),
    stockAdjustmentId: adjustmentId,
    variantId: item.variantId,
    expectedQuantityMilli: item.expectedQuantityMilli,
    countedQuantityMilli: item.countedQuantityMilli,
    quantityDeltaMilli: item.countedQuantityMilli - item.expectedQuantityMilli,
    movementId: uuidv7({ nowMs }),
  }));

  await runLocalTransaction(
    db,
    ['stockAdjustments', 'stockAdjustmentItems', 'inventoryMovements', 'inventory'],
    async () => {
      await db.stockAdjustments.add({
        id: adjustmentId,
        branchId: meta.branchId,
        reasonCode: input.reasonCode,
        note: input.note ?? null,
        businessDate,
        occurredAt,
        opId,
        unconfirmed: 1,
      });

      for (const item of itemsDto) {
        await db.stockAdjustmentItems.add(item);
        await db.inventoryMovements.add({
          id: item.movementId,
          branchId: meta.branchId,
          variantId: item.variantId,
          type: movementType,
          quantityDeltaMilli: item.quantityDeltaMilli,
          refType: 'STOCK_ADJUSTMENT',
          refId: adjustmentId,
          occurredAt,
          note: input.note ?? input.reasonCode,
          opId,
          unconfirmed: 1,
          serverSeq: null,
        });

        const existingInv = await db.inventory
          .where('[branchId+variantId]')
          .equals([meta.branchId, item.variantId])
          .first();
        if (!existingInv) {
          await db.inventory.add({
            id: `${meta.branchId}:${item.variantId}`,
            branchId: meta.branchId,
            variantId: item.variantId,
            serverQtyMilli: 0,
            quantityMilli: item.quantityDeltaMilli,
            lastSeq: 0,
          });
        }
      }

      await appendOperation(db, {
        type: 'inventory.adjust',
        payload: {
          adjustment: {
            id: adjustmentId,
            reasonCode: input.reasonCode,
            ...(input.note ? { note: input.note } : {}),
          },
          items: itemsDto,
        },
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: adjustmentId,
        opId,
      });
    },
  );

  return { adjustmentId };
}

export async function listStockMovements(
  db: PosDatabase,
  limit = 100,
): Promise<StockMovementView[]> {
  const [movements, variants, products] = await Promise.all([
    db.inventoryMovements.toArray(),
    db.productVariants.toArray(),
    db.products.toArray(),
  ]);
  const prodNameById = new Map<string, string>();
  for (const p of products) prodNameById.set(asString(p.id), asString(p.name));
  const variantInfo = new Map<string, { productName: string; variantName: string }>();
  for (const v of variants) {
    variantInfo.set(asString(v.id), {
      productName: prodNameById.get(asString(v.productId)) ?? 'Product',
      variantName: asString(v.name, 'Default'),
    });
  }

  return movements
    .sort((a, b) => asString(b.occurredAt).localeCompare(asString(a.occurredAt)))
    .slice(0, limit)
    .map((m) => {
      const info = variantInfo.get(asString(m.variantId));
      return {
        id: asString(m.id),
        variantId: asString(m.variantId),
        productName: info?.productName ?? 'Product',
        variantName: info?.variantName ?? 'Default',
        type: asString(m.type),
        quantityDeltaMilli: asNumber(m.quantityDeltaMilli, 0),
        occurredAt: asString(m.occurredAt),
        note: asNullableString(m.note),
        unconfirmed: m.unconfirmed === 1,
      };
    });
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export async function listPurchases(db: PosDatabase): Promise<PurchaseView[]> {
  const [purchases, items, payments, suppliers, variants, products] = await Promise.all([
    db.purchases.toArray(),
    db.purchaseItems.toArray(),
    db.purchasePayments.toArray(),
    db.suppliers.toArray(),
    db.productVariants.toArray(),
    db.products.toArray(),
  ]);

  const supplierNames = new Map<string, string>();
  for (const s of suppliers) supplierNames.set(asString(s.id), asString(s.name));
  const prodNames = new Map<string, string>();
  for (const p of products) prodNames.set(asString(p.id), asString(p.name));
  const variantProdNames = new Map<string, string>();
  for (const v of variants) {
    variantProdNames.set(asString(v.id), prodNames.get(asString(v.productId)) ?? 'Item');
  }

  const paidByPurchase = new Map<string, number>();
  for (const pay of payments) {
    const pid = asString(pay.purchaseId);
    paidByPurchase.set(pid, (paidByPurchase.get(pid) ?? 0) + asNumber(pay.amount, 0));
  }

  const itemsByPurchase = new Map<string, PurchaseView['items'][number][]>();
  for (const item of items) {
    const pid = asString(item.purchaseId);
    const list = itemsByPurchase.get(pid) ?? [];
    list.push({
      id: asString(item.id),
      variantId: asString(item.variantId),
      productUnitId: asString(item.productUnitId),
      productName: variantProdNames.get(asString(item.variantId)) ?? 'Item',
      unitFactorMilli: asNumber(item.unitFactorMilli, 1000),
      orderedQuantityMilli: asNumber(item.orderedQuantityMilli, 0),
      receivedQuantityMilli: asNumber(item.receivedQuantityMilli, 0),
      unitCost: asNumber(item.unitCost, 0),
      lineTotal: asNumber(item.lineTotal, 0),
    });
    itemsByPurchase.set(pid, list);
  }

  return purchases
    .sort((a, b) => asString(b.orderedAt).localeCompare(asString(a.orderedAt)))
    .map((p) => {
      const id = asString(p.id);
      return {
        id,
        purchaseNumber: asString(p.purchaseNumber),
        supplierId: asString(p.supplierId),
        supplierName: supplierNames.get(asString(p.supplierId)) ?? 'Supplier',
        status: asString(p.status, 'ORDERED'),
        total: asNumber(p.total, 0),
        paidTotal: paidByPurchase.get(id) ?? 0,
        orderedAt: asNullableString(p.orderedAt),
        note: asNullableString(p.note),
        items: itemsByPurchase.get(id) ?? [],
      };
    });
}

export async function createPurchase(
  db: PosDatabase,
  input: {
    readonly supplierId: string;
    readonly note?: string;
    readonly items: readonly {
      readonly variantId: string;
      readonly productUnitId: string;
      readonly unitFactorMilli: number;
      readonly orderedQuantityMilli: number;
      readonly unitCost: number;
    }[];
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<{ readonly purchaseId: string; readonly purchaseNumber: string }> {
  if (input.items.length === 0) throw new Error('Purchase needs at least one line item');
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const purchaseId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const itemsDto: OperationPayload<'purchase.create'>['items'] = input.items.map((item) => {
    const lineTotal = lineGrossAmount(item.unitCost, item.orderedQuantityMilli);
    return {
      id: uuidv7({ nowMs }),
      purchaseId,
      variantId: item.variantId,
      productUnitId: item.productUnitId,
      unitFactorMilli: item.unitFactorMilli,
      orderedQuantityMilli: item.orderedQuantityMilli,
      receivedQuantityMilli: 0,
      unitCost: item.unitCost,
      lineTotal,
    };
  });
  const total = itemsDto.reduce((sum, i) => sum + i.lineTotal, 0);

  let purchaseNumber = '';
  await runLocalTransaction(db, ['purchases', 'purchaseItems'], async () => {
    const counters = (await getMeta(db, 'receiptCounters')) ?? {};
    const key = `${meta.branchId}:${businessDate}:PO`;
    const nextSeq = (counters[key] ?? 0) + 1;
    purchaseNumber = `PO-${formatReceiptDateStamp(businessDate)}-${String(nextSeq).padStart(3, '0')}`;
    await setMeta(db, 'receiptCounters', { ...counters, [key]: nextSeq });

    const purchaseDto: OperationPayload<'purchase.create'>['purchase'] = {
      id: purchaseId,
      supplierId: input.supplierId,
      purchaseNumber,
      status: 'ORDERED',
      orderedAt: occurredAt,
      total,
      ...(input.note ? { note: input.note } : {}),
    };

    await db.purchases.add({ ...purchaseDto, branchId: meta.branchId, version: 1, opId });
    for (const item of itemsDto) {
      await db.purchaseItems.add(item);
    }

    await appendOperation(db, {
      type: 'purchase.create',
      payload: { purchase: purchaseDto, items: itemsDto },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: purchaseId,
      opId,
    });
  });

  return { purchaseId, purchaseNumber };
}

export async function receivePurchase(
  db: PosDatabase,
  input: {
    readonly purchaseId: string;
    readonly note?: string;
    readonly items: readonly {
      readonly purchaseItemId: string;
      readonly qtyMilli: number;
      readonly unitCost: number;
    }[];
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  if (input.items.length === 0) throw new Error('Receive at least one item');
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const purchase = await db.purchases.get(input.purchaseId);
  if (!purchase) throw new Error('Purchase not found');
  const purchaseItems = await db.purchaseItems
    .where('purchaseId')
    .equals(input.purchaseId)
    .toArray();
  const itemById = new Map<string, LocalRecord>();
  for (const pi of purchaseItems) itemById.set(asString(pi.id), pi);

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const receiptId = uuidv7({ nowMs });
  const supplierLedgerId = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  let receiptValueTotal = 0;
  const preparedItems = input.items.map((req) => {
    const pi = itemById.get(req.purchaseItemId);
    if (!pi) throw new Error(`Purchase item ${req.purchaseItemId} not found`);
    receiptValueTotal += lineGrossAmount(req.unitCost, req.qtyMilli);
    const movementId = uuidv7({ nowMs });
    return {
      dto: {
        id: uuidv7({ nowMs }),
        purchaseReceiptId: receiptId,
        purchaseItemId: req.purchaseItemId,
        qtyMilli: req.qtyMilli,
        unitCost: req.unitCost,
        movementId,
      },
      variantId: asString(pi.variantId),
      baseDeltaMilli: toBaseQtyMilli(req.qtyMilli, asNumber(pi.unitFactorMilli, 1000)),
      newReceivedQtyMilli: asNumber(pi.receivedQuantityMilli, 0) + req.qtyMilli,
    };
  });

  await runLocalTransaction(
    db,
    [
      'purchases',
      'purchaseItems',
      'purchaseReceipts',
      'purchaseReceiptItems',
      'inventoryMovements',
      'supplierTransactions',
    ],
    async () => {
      await db.purchaseReceipts.add({
        id: receiptId,
        purchaseId: input.purchaseId,
        note: input.note ?? null,
        occurredAt,
        opId,
        unconfirmed: 1,
      });

      const updatedQtyMap = new Map<string, number>();
      for (const prep of preparedItems) {
        await db.purchaseReceiptItems.add(prep.dto);
        await db.purchaseItems.update(prep.dto.purchaseItemId, {
          receivedQuantityMilli: prep.newReceivedQtyMilli,
        });
        updatedQtyMap.set(prep.dto.purchaseItemId, prep.newReceivedQtyMilli);

        await db.inventoryMovements.add({
          id: prep.dto.movementId,
          branchId: meta.branchId,
          variantId: prep.variantId,
          type: 'PURCHASE_RECEIPT',
          quantityDeltaMilli: prep.baseDeltaMilli,
          refType: 'PURCHASE_RECEIPT',
          refId: receiptId,
          occurredAt,
          note: asString(purchase.purchaseNumber),
          opId,
          unconfirmed: 1,
          serverSeq: null,
        });
      }

      const allReceived = purchaseItems.every((pi) => {
        const id = asString(pi.id);
        const rec = updatedQtyMap.get(id) ?? asNumber(pi.receivedQuantityMilli, 0);
        return rec >= asNumber(pi.orderedQuantityMilli, 0);
      });
      await db.purchases.update(input.purchaseId, {
        status: allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED',
      });

      await db.supplierTransactions.add({
        id: supplierLedgerId,
        supplierId: asString(purchase.supplierId),
        type: 'PURCHASE',
        amount: receiptValueTotal,
        refType: 'PURCHASE_RECEIPT',
        refId: receiptId,
        occurredAt,
        businessDate,
        reason: asString(purchase.purchaseNumber),
        opId,
        unconfirmed: 1,
        serverSeq: null,
      });

      await appendOperation(db, {
        type: 'purchase.receive',
        payload: {
          receipt: {
            id: receiptId,
            purchaseId: input.purchaseId,
            ...(input.note ? { note: input.note } : {}),
          },
          items: preparedItems.map((p) => p.dto),
          supplierLedgerId,
        },
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: receiptId,
        opId,
      });
    },
  );
}

export async function recordPurchasePayment(
  db: PosDatabase,
  input: {
    readonly purchaseId: string;
    readonly method: PaymentMethod;
    readonly amount: number;
    readonly reference?: string;
    readonly cashSessionId: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');
  const purchase = await db.purchases.get(input.purchaseId);
  if (!purchase) throw new Error('Purchase not found');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const paymentId = uuidv7({ nowMs });
  const supplierLedgerId = uuidv7({ nowMs });
  const cashMovementId =
    input.method === 'CASH' && input.cashSessionId ? uuidv7({ nowMs }) : undefined;
  const opId = uuidv7({ nowMs });

  const paymentDto: OperationPayload<'purchase.recordPayment'>['payment'] = {
    id: paymentId,
    purchaseId: input.purchaseId,
    method: input.method,
    amount: input.amount,
    ...(input.reference ? { reference: input.reference } : {}),
    ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
  };

  await runLocalTransaction(
    db,
    ['purchasePayments', 'supplierTransactions', 'cashMovements'],
    async () => {
      await db.purchasePayments.add({
        ...paymentDto,
        occurredAt,
        opId,
        unconfirmed: 1,
      });
      await db.supplierTransactions.add({
        id: supplierLedgerId,
        supplierId: asString(purchase.supplierId),
        type: 'PAYMENT',
        amount: -Math.abs(input.amount),
        refType: 'PURCHASE_PAYMENT',
        refId: paymentId,
        occurredAt,
        businessDate,
        reason: asString(purchase.purchaseNumber),
        opId,
        unconfirmed: 1,
        serverSeq: null,
      });
      if (cashMovementId && input.cashSessionId) {
        await db.cashMovements.add({
          id: cashMovementId,
          cashSessionId: input.cashSessionId,
          type: 'PURCHASE_PAYMENT',
          amount: -Math.abs(input.amount),
          refType: 'PURCHASE_PAYMENT',
          refId: paymentId,
          occurredAt,
          note: asString(purchase.purchaseNumber),
          opId,
          unconfirmed: 1,
        });
      }
      await appendOperation(db, {
        type: 'purchase.recordPayment',
        payload: {
          payment: paymentDto,
          supplierLedgerId,
          ...(cashMovementId ? { cashMovementId } : {}),
        },
        branchId: meta.branchId,
        actorMemberId: input.actorMemberId,
        occurredAt,
        entityId: paymentId,
        opId,
      });
    },
  );
}

// ---------------------------------------------------------------------------
// Expenses & Expense Categories
// ---------------------------------------------------------------------------

export async function listExpenseCategories(db: PosDatabase): Promise<ExpenseCategoryView[]> {
  const rows = await db.expenseCategories.toArray();
  return rows
    .filter((r) => !r.deletedAt)
    .map((r) => ({
      id: asString(r.id),
      name: asString(r.name),
      nameAlt: asNullableString(r.nameAlt),
      isActive: asBoolean(r.isActive, true),
    }));
}

export async function createExpenseCategory(
  db: PosDatabase,
  input: {
    readonly name: string;
    readonly nameAlt?: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<ExpenseCategoryView> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const id = uuidv7({ nowMs });
  const opId = uuidv7({ nowMs });

  const categoryDto: OperationPayload<'expenseCategory.create'>['category'] = {
    id,
    name: input.name.trim(),
    ...(input.nameAlt ? { nameAlt: input.nameAlt.trim() } : {}),
    isActive: true,
  };

  await runLocalTransaction(db, ['expenseCategories'], async () => {
    await db.expenseCategories.add({ ...categoryDto, version: 1, opId });
    await appendOperation(db, {
      type: 'expenseCategory.create',
      payload: { category: categoryDto },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: id,
      opId,
    });
  });

  return { id, name: categoryDto.name, nameAlt: categoryDto.nameAlt ?? null, isActive: true };
}

export async function listExpenses(db: PosDatabase): Promise<ExpenseView[]> {
  const [expenses, categories] = await Promise.all([
    db.expenses.toArray(),
    db.expenseCategories.toArray(),
  ]);
  const catNames = new Map<string, string>();
  for (const c of categories) catNames.set(asString(c.id), asString(c.name));

  return expenses
    .sort((a, b) => asString(b.occurredAt).localeCompare(asString(a.occurredAt)))
    .map((e) => ({
      id: asString(e.id),
      categoryId: asString(e.categoryId),
      categoryName: catNames.get(asString(e.categoryId)) ?? 'General',
      amount: asNumber(e.amount, 0),
      method: asString(e.method, 'CASH') as PaymentMethod,
      businessDate: asString(e.businessDate),
      occurredAt: asString(e.occurredAt),
      note: asNullableString(e.note),
      voided: Boolean(e.voidedAt || e.voided),
      unconfirmed: e.unconfirmed === 1,
    }));
}

export async function recordExpense(
  db: PosDatabase,
  input: {
    readonly categoryId: string;
    readonly amount: number;
    readonly method: PaymentMethod;
    readonly note?: string;
    readonly cashSessionId: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<{ readonly expenseId: string }> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const businessDate = formatBusinessDate(nowMs, meta.branchTimeZone);
  const expenseId = uuidv7({ nowMs });
  const cashMovementId =
    input.method === 'CASH' && input.cashSessionId ? uuidv7({ nowMs }) : undefined;
  const opId = uuidv7({ nowMs });

  const expenseDto: OperationPayload<'expense.record'>['expense'] = {
    id: expenseId,
    categoryId: input.categoryId,
    amount: input.amount,
    method: input.method,
    ...(input.note ? { note: input.note } : {}),
    ...(input.cashSessionId ? { cashSessionId: input.cashSessionId } : {}),
  };

  await runLocalTransaction(db, ['expenses', 'cashMovements'], async () => {
    await db.expenses.add({
      ...expenseDto,
      branchId: meta.branchId,
      businessDate,
      occurredAt,
      opId,
      unconfirmed: 1,
    });
    if (cashMovementId && input.cashSessionId) {
      await db.cashMovements.add({
        id: cashMovementId,
        cashSessionId: input.cashSessionId,
        type: 'EXPENSE',
        amount: -Math.abs(input.amount),
        refType: 'EXPENSE',
        refId: expenseId,
        occurredAt,
        note: input.note ?? 'Expense',
        opId,
        unconfirmed: 1,
      });
    }
    await appendOperation(db, {
      type: 'expense.record',
      payload: {
        expense: expenseDto,
        ...(cashMovementId ? { cashMovementId } : {}),
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: expenseId,
      opId,
    });
  });

  return { expenseId };
}

export async function voidExpense(
  db: PosDatabase,
  input: {
    readonly expenseId: string;
    readonly reason: string;
    readonly cashSessionId: string | null;
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');
  const existing = await db.expenses.get(input.expenseId);
  if (!existing) throw new Error('Expense not found');

  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const opId = uuidv7({ nowMs });
  const reversalCashMovementId =
    existing.method === 'CASH' && input.cashSessionId ? uuidv7({ nowMs }) : undefined;

  await runLocalTransaction(db, ['expenses', 'cashMovements'], async () => {
    await db.expenses.update(input.expenseId, {
      voided: true,
      voidedAt: occurredAt,
      voidReason: input.reason,
    });
    if (reversalCashMovementId && input.cashSessionId) {
      await db.cashMovements.add({
        id: reversalCashMovementId,
        cashSessionId: input.cashSessionId,
        type: 'CASH_IN',
        amount: Math.abs(asNumber(existing.amount, 0)),
        refType: 'EXPENSE',
        refId: input.expenseId,
        occurredAt,
        note: `Void expense: ${input.reason}`,
        opId,
        unconfirmed: 1,
      });
    }
    await appendOperation(db, {
      type: 'expense.void',
      payload: {
        expenseId: input.expenseId,
        reason: input.reason,
        ...(reversalCashMovementId ? { reversalCashMovementId } : {}),
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: input.expenseId,
      opId,
    });
  });
}

// ---------------------------------------------------------------------------
// Offline Local Reports (Scenario R — with asOf timestamp)
// ---------------------------------------------------------------------------

export async function computeLocalReports(
  db: PosDatabase,
  fromDate: string,
  toDate: string,
  nowMs = Date.now(),
): Promise<LocalReportSummary> {
  const [sales, payments, returns, expenses, catalog, cashSessions, customers, suppliers] =
    await Promise.all([
      db.sales.toArray(),
      db.salePayments.toArray(),
      db.saleReturns.toArray(),
      db.expenses.toArray(),
      searchCatalog(db, ''),
      listCashSessions(db),
      listCustomers(db),
      listSuppliers(db),
    ]);

  const inRange = (bDate: string): boolean => bDate >= fromDate && bDate <= toDate;

  const filteredSales = sales.filter((s) => inRange(asString(s.businessDate)));
  const filteredSaleIds = new Set(filteredSales.map((s) => asString(s.id)));

  let grossSales = 0;
  let totalDiscounts = 0;
  let taxCollected = 0;
  let creditIssued = 0;

  for (const s of filteredSales) {
    grossSales += asNumber(s.subtotal, 0);
    totalDiscounts += asNumber(s.lineDiscountTotal, 0) + asNumber(s.orderDiscountTotal, 0);
    taxCollected += asNumber(s.taxTotal, 0);
    creditIssued += asNumber(s.creditAmount, 0);
  }

  const filteredReturns = returns.filter((r) => inRange(asString(r.businessDate)));
  const totalReturns = filteredReturns.reduce((acc, r) => acc + asNumber(r.total, 0), 0);

  const netSales = filteredSales.reduce((acc, s) => acc + asNumber(s.total, 0), 0) - totalReturns;

  const totalExpenses = expenses
    .filter((e) => !e.voided && !e.voidedAt && inRange(asString(e.businessDate)))
    .reduce((acc, e) => acc + asNumber(e.amount, 0), 0);

  const byMethod = new Map<
    PaymentMethod,
    { total: number; unverifiedTotal: number; count: number }
  >();
  for (const p of payments) {
    if (!filteredSaleIds.has(asString(p.saleId))) continue;
    const method = asString(p.method, 'CASH') as PaymentMethod;
    const amount = asNumber(p.amount, 0);
    const isUnverified = p.verificationStatus === 'UNVERIFIED';
    const curr = byMethod.get(method) ?? { total: 0, unverifiedTotal: 0, count: 0 };
    curr.total += amount;
    if (isUnverified) curr.unverifiedTotal += amount;
    curr.count += 1;
    byMethod.set(method, curr);
  }

  const lowStockItems = catalog
    .filter(
      (item) =>
        item.trackStock &&
        ((item.lowStockThresholdMilli !== null &&
          item.displayedStockMilli <= item.lowStockThresholdMilli) ||
          item.displayedStockMilli <= 0),
    )
    .map((item) => ({
      variantId: item.variantId,
      productName: item.productName,
      variantName: item.variantName,
      displayedStockMilli: item.displayedStockMilli,
      thresholdMilli: item.lowStockThresholdMilli ?? 0,
    }));

  const customerReceivablesTotal = customers.reduce(
    (sum, c) => sum + Math.max(0, c.displayedBalance),
    0,
  );
  const supplierPayablesTotal = suppliers.reduce(
    (sum, s) => sum + Math.max(0, s.displayedBalance),
    0,
  );

  return {
    asOf: new Date(nowMs).toISOString(),
    fromDate,
    toDate,
    totalSalesCount: filteredSales.length,
    grossSales,
    totalDiscounts,
    totalReturns,
    netSales,
    taxCollected,
    creditIssued,
    totalExpenses,
    byPaymentMethod: Array.from(byMethod.entries()).map(([method, stats]) => ({
      method,
      ...stats,
    })),
    lowStockItems,
    cashSessions,
    customerReceivablesTotal,
    supplierPayablesTotal,
    topCustomers: [...customers]
      .sort((a, b) => b.displayedBalance - a.displayedBalance)
      .slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// Outbox, Conflicts, Local Reference Lists
// ---------------------------------------------------------------------------

export async function listOutbox(db: PosDatabase): Promise<OutboxRowView[]> {
  const rows = await db.syncOperations.toArray();
  return rows
    .sort((a, b) => b.deviceSeq - a.deviceSeq)
    .map((op) => ({
      opId: op.opId,
      deviceSeq: op.deviceSeq,
      type: op.type,
      status: op.status,
      ...(op.entityId !== undefined ? { entityId: op.entityId } : {}),
      attemptCount: op.attemptCount,
      occurredAt: op.occurredAt,
      ...(op.lastError !== undefined ? { lastError: op.lastError } : {}),
      ...(op.resultCode !== undefined ? { resultCode: op.resultCode } : {}),
    }));
}

export async function getOutboxCounts(db: PosDatabase): Promise<OutboxSummaryCounts> {
  const rows = await db.syncOperations.toArray();
  const counts = {
    PENDING: 0,
    IN_FLIGHT: 0,
    BLOCKED: 0,
    REJECTED: 0,
    QUARANTINED: 0,
    ACKED: 0,
  };
  for (const op of rows) {
    counts[op.status] += 1;
  }
  return counts;
}

export async function listLocalConflicts(
  db: PosDatabase,
): Promise<readonly Record<string, unknown>[]> {
  return db.syncConflicts.toArray();
}

export async function listLocalUnits(
  db: PosDatabase,
): Promise<readonly { id: string; name: string; symbol: string; allowDecimal: boolean }[]> {
  const rows = await db.units.toArray();
  return rows.map((u) => ({
    id: asString(u.id),
    name: asString(u.name),
    symbol: asString(u.symbol, asString(u.name)),
    allowDecimal: asBoolean(u.allowDecimal, false),
  }));
}

export async function listLocalTaxRates(
  db: PosDatabase,
): Promise<readonly { id: string; name: string; rateBp: number; isInclusive: boolean }[]> {
  const rows = await db.taxRates.toArray();
  return rows.map((t) => ({
    id: asString(t.id),
    name: asString(t.name),
    rateBp: asNumber(t.rateBp, 0),
    isInclusive: asBoolean(t.isInclusive, false),
  }));
}

export async function updateLocalSetting(
  db: PosDatabase,
  input: {
    readonly key: string;
    readonly value: unknown;
    readonly scope: 'ORGANIZATION' | 'BRANCH';
    readonly actorMemberId: string;
    readonly nowMs?: number;
  },
): Promise<void> {
  const meta = await getWorkspaceMeta(db);
  if (!meta) throw new Error('Workspace is not initialized');
  const nowMs = input.nowMs ?? Date.now();
  const occurredAt = new Date(nowMs).toISOString();
  const opId = uuidv7({ nowMs });
  const existing = (await db.settings.toArray()).find(
    (s) =>
      s.key === input.key &&
      (input.scope === 'BRANCH' ? s.branchId === meta.branchId : !s.branchId),
  );
  const id = existing ? asString(existing.id) : uuidv7({ nowMs });

  await runLocalTransaction(db, ['settings'], async () => {
    await db.settings.put({
      id,
      key: input.key,
      value: input.value,
      scope: input.scope,
      branchId: input.scope === 'BRANCH' ? meta.branchId : null,
      version: asNumber(existing?.version, 0) + 1,
    });
    await appendOperation(db, {
      type: 'settings.update',
      payload: {
        scope: input.scope,
        key: input.key,
        base: existing?.value ?? null,
        value: (input.value ?? null) as Record<string, unknown> | string | number | boolean | null,
      },
      branchId: meta.branchId,
      actorMemberId: input.actorMemberId,
      occurredAt,
      entityId: id,
      opId,
    });
  });
}

// ---------------------------------------------------------------------------
// Demo Offline Workspace Seeder (Myanmar Retail Sample Catalog)
// ---------------------------------------------------------------------------

export interface DemoWorkspaceCredentials {
  readonly organizationId: string;
  readonly branchId: string;
  readonly deviceId: string;
  readonly ownerMemberId: string;
  readonly ownerPin: string;
  readonly cashierMemberId: string;
  readonly cashierPin: string;
}

export async function seedDemoOfflineWorkspace(
  db: PosDatabase,
  nowMs = Date.now(),
): Promise<DemoWorkspaceCredentials> {
  const orgId = uuidv7({ nowMs });
  const branchId = uuidv7({ nowMs });
  const deviceId = uuidv7({ nowMs });
  const syncEpoch = uuidv7({ nowMs });

  const ownerRoleId = uuidv7({ nowMs });
  const cashierRoleId = uuidv7({ nowMs });
  const ownerMemberId = uuidv7({ nowMs });
  const cashierMemberId = uuidv7({ nowMs });

  const ownerPin = '123456';
  const cashierPin = '111111';
  const [ownerVerifier, cashierVerifier] = await Promise.all([
    createLocalPinVerifier(ownerPin, 'demoowner'),
    createLocalPinVerifier(cashierPin, 'democashier'),
  ]);

  const unitBottleId = uuidv7({ nowMs });
  const unitPackId = uuidv7({ nowMs });
  const unitBagId = uuidv7({ nowMs });
  const unitBarId = uuidv7({ nowMs });
  const tax5Id = uuidv7({ nowMs });

  const catDrinksId = uuidv7({ nowMs });
  const catGroceryId = uuidv7({ nowMs });
  const catCareId = uuidv7({ nowMs });

  const expUtilitiesId = uuidv7({ nowMs });
  const expSuppliesId = uuidv7({ nowMs });

  const customerId = uuidv7({ nowMs });
  const supplierId = uuidv7({ nowMs });

  const sampleProducts = [
    {
      name: 'Drinking Water 1L',
      nameAlt: 'သောက်ရေသန့် ၁ လီတာ',
      categoryId: catDrinksId,
      sku: 'DRK-WTR-1L',
      barcode: '8888001000011',
      unitId: unitBottleId,
      retailPrice: 500,
      wholesalePrice: 420,
      standardCost: 350,
      stockMilli: 48_000,
      lowStockMilli: 12_000,
    },
    {
      name: 'Sunday Coffee Mix 3-in-1 (30s)',
      nameAlt: 'ဆန်းဒေး ကော်ဖီမစ် ၃၀ ထုပ်',
      categoryId: catDrinksId,
      sku: 'DRK-COF-30',
      barcode: '8888001000028',
      unitId: unitPackId,
      retailPrice: 6500,
      wholesalePrice: 6000,
      standardCost: 5200,
      stockMilli: 24_000,
      lowStockMilli: 5_000,
    },
    {
      name: 'Royal Myanmar Tea Mix',
      nameAlt: 'ရွိုင်ရယ် လက်ဖက်ရည်ထုပ်',
      categoryId: catDrinksId,
      sku: 'DRK-TEA-30',
      barcode: '8888001000035',
      unitId: unitPackId,
      retailPrice: 7200,
      wholesalePrice: 6700,
      standardCost: 5900,
      stockMilli: 18_000,
      lowStockMilli: 5_000,
    },
    {
      name: 'Shwe Bo Paw San Rice 5kg',
      nameAlt: 'ရွှေဘိုပေါ်ဆန်း ဆန် ၅ ကီလို',
      categoryId: catGroceryId,
      sku: 'GRC-RIC-5K',
      barcode: '8888002000018',
      unitId: unitBagId,
      retailPrice: 18500,
      wholesalePrice: 17500,
      standardCost: 15800,
      stockMilli: 15_000,
      lowStockMilli: 4_000,
    },
    {
      name: 'Herbal Bath Soap 100g',
      nameAlt: 'သဘာဝ ရေချိုးဆပ်ပြာ',
      categoryId: catCareId,
      sku: 'CAR-SOP-100',
      barcode: '8888003000015',
      unitId: unitBarId,
      retailPrice: 1200,
      wholesalePrice: 1050,
      standardCost: 850,
      stockMilli: 4_000,
      lowStockMilli: 6_000,
    },
  ];

  const nowIso = new Date(nowMs).toISOString();

  await db.transaction(
    'rw',
    [
      db.meta,
      db.organizations,
      db.branches,
      db.roles,
      db.members,
      db.settings,
      db.units,
      db.taxRates,
      db.productCategories,
      db.products,
      db.productVariants,
      db.productUnits,
      db.productBarcodes,
      db.productPrices,
      db.inventory,
      db.customers,
      db.suppliers,
      db.expenseCategories,
    ],
    async () => {
      await setMeta(db, 'deviceId', deviceId);
      await setMeta(db, 'branchId', branchId);
      await setMeta(db, 'deviceCode', 'POS01');
      await setMeta(db, 'nextDeviceSeq', 1);
      await setMeta(db, 'receiptCounters', {});
      await setMeta(db, 'bootstrapState', 'READY');
      await setMeta(db, 'syncEpoch', syncEpoch);
      await setMeta(db, 'clockOffsetMs', 0);
      await db.meta.put({ key: DEMO_MODE_META_KEY, value: true });
      await db.meta.put({ key: LAST_SYNCED_AT_META_KEY, value: nowIso });

      await db.organizations.put({
        id: orgId,
        name: 'Shwe Mingalar Mart',
        currencyCode: 'MMK',
        currencyExponent: 0,
      });

      await db.branches.put({
        id: branchId,
        organizationId: orgId,
        name: 'Yangon Main Counter',
        code: 'YGN',
        address: 'No. 42, Pyay Road, Kamayut, Yangon',
        phone: '+959791234567',
        timeZone: DEFAULT_TIME_ZONE,
      });

      await db.roles.bulkPut([
        {
          id: ownerRoleId,
          name: 'OWNER',
          isSystem: true,
          permissions: [...SYSTEM_ROLE_PERMISSIONS.OWNER],
        },
        {
          id: cashierRoleId,
          name: 'CASHIER',
          isSystem: true,
          permissions: [...SYSTEM_ROLE_PERMISSIONS.CASHIER],
        },
      ]);

      await db.members.bulkPut([
        {
          id: ownerMemberId,
          name: 'U Kyaw Min (Owner)',
          email: 'owner@shwemingalar.mm',
          phone: '+959791112233',
          roleId: ownerRoleId,
          roleName: 'OWNER',
          status: 'ACTIVE',
          isActive: true,
          pinVerifier: ownerVerifier,
          discountLimitBp: DEFAULT_DISCOUNT_LIMIT_BP.OWNER,
        },
        {
          id: cashierMemberId,
          name: 'Ma Su Hlaing (Cashier)',
          email: 'cashier@shwemingalar.mm',
          phone: '+959794445566',
          roleId: cashierRoleId,
          roleName: 'CASHIER',
          status: 'ACTIVE',
          isActive: true,
          pinVerifier: cashierVerifier,
          discountLimitBp: DEFAULT_DISCOUNT_LIMIT_BP.CASHIER,
        },
      ]);

      await db.settings.bulkPut([
        {
          id: uuidv7({ nowMs }),
          key: 'sales.cashRoundingUnit',
          scope: 'ORGANIZATION',
          branchId: null,
          value: 0,
        },
        {
          id: uuidv7({ nowMs }),
          key: 'receipt.headerText',
          scope: 'BRANCH',
          branchId,
          value: 'Shwe Mingalar Mart — Quality Goods Everyday',
        },
        {
          id: uuidv7({ nowMs }),
          key: 'receipt.footerText',
          scope: 'BRANCH',
          branchId,
          value: 'Thank you! ကျေးဇူးတင်ပါသည်။',
        },
      ]);

      await db.units.bulkPut([
        { id: unitBottleId, name: 'Bottle', symbol: 'btl', allowDecimal: false },
        { id: unitPackId, name: 'Pack', symbol: 'pack', allowDecimal: false },
        { id: unitBagId, name: 'Bag', symbol: 'bag', allowDecimal: true },
        { id: unitBarId, name: 'Bar', symbol: 'bar', allowDecimal: false },
      ]);

      await db.taxRates.put({
        id: tax5Id,
        name: 'Commercial Tax 5%',
        rateBp: 500,
        isInclusive: true,
        isDefault: false,
      });

      await db.productCategories.bulkPut([
        { id: catDrinksId, name: 'Drinks', nameAlt: 'အချိုရည်နှင့်ကော်ဖီ', sortOrder: 1 },
        { id: catGroceryId, name: 'Grocery', nameAlt: 'ကုန်ခြောက်', sortOrder: 2 },
        { id: catCareId, name: 'Personal Care', nameAlt: 'တစ်ကိုယ်ရေသုံး', sortOrder: 3 },
      ]);

      for (const p of sampleProducts) {
        const productId = uuidv7({ nowMs });
        const variantId = uuidv7({ nowMs });
        const productUnitId = uuidv7({ nowMs });
        await db.products.put({
          id: productId,
          categoryId: p.categoryId,
          name: p.name,
          nameAlt: p.nameAlt,
          trackStock: true,
          isActive: true,
          version: 1,
        });
        await db.productVariants.put({
          id: variantId,
          productId,
          name: 'Standard',
          sku: p.sku,
          baseUnitId: p.unitId,
          standardCost: p.standardCost,
          lowStockThresholdMilli: p.lowStockMilli,
          isDefault: 1,
          isActive: 1,
          version: 1,
        });
        await db.productUnits.put({
          id: productUnitId,
          variantId,
          unitId: p.unitId,
          factorMilli: 1000,
          isBase: 1,
        });
        await db.productBarcodes.put({
          id: uuidv7({ nowMs }),
          variantId,
          productUnitId,
          code: p.barcode,
        });
        await db.productPrices.bulkPut([
          {
            id: uuidv7({ nowMs }),
            variantId,
            productUnitId,
            priceType: 'RETAIL',
            branchId: null,
            amount: p.retailPrice,
          },
          {
            id: uuidv7({ nowMs }),
            variantId,
            productUnitId,
            priceType: 'WHOLESALE',
            branchId: null,
            amount: p.wholesalePrice,
          },
        ]);
        await db.inventory.put({
          id: `${branchId}:${variantId}`,
          branchId,
          variantId,
          serverQtyMilli: p.stockMilli,
          quantityMilli: p.stockMilli,
          lastSeq: 0,
        });
      }

      await db.customers.put({
        id: customerId,
        name: 'Daw Mya Mya (Aung Mingalar Tea Shop)',
        nameNormalized: normalizeSearchText('Daw Mya Mya (Aung Mingalar Tea Shop)'),
        phone: '+959792223344',
        note: 'Regular wholesale customer',
        creditLimit: 200_000,
        serverBalance: 15_000,
        lastSeq: 0,
        version: 1,
      });

      await db.suppliers.put({
        id: supplierId,
        name: 'Golden Star Wholesale Distribution',
        nameNormalized: normalizeSearchText('Golden Star Wholesale Distribution'),
        phone: '+959798889900',
        note: 'Weekly beverage & rice delivery',
        serverBalance: 85_000,
        lastSeq: 0,
        version: 1,
      });

      await db.expenseCategories.bulkPut([
        { id: expUtilitiesId, name: 'Electricity & Water', nameAlt: 'မီတာခနှင့်ရေခ', isActive: true },
        { id: expSuppliesId, name: 'Shop Supplies', nameAlt: 'ဆိုင်သုံးပစ္စည်း', isActive: true },
      ]);
    },
  );

  return {
    organizationId: orgId,
    branchId,
    deviceId,
    ownerMemberId,
    ownerPin,
    cashierMemberId,
    cashierPin,
  };
}
