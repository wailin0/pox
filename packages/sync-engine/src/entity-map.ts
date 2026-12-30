/**
 * Internal entity-name mapping and atomic pull-page application shared by
 * `BootstrapRunner` and `SyncEngine`.
 */
import type { LocalRecord, LocalTableName, PosDatabase } from '@pos/local-db';
import type { OperationType } from '@pos/validation';
import type { OutboxOperationRecord, PullChange, PullResponse } from './types.js';
import { isLedgerConfirmedByRow, rebaseStateRecord } from './watermark.js';

/** Business tables that may be populated by bootstrap or pull (never outbox/meta/deviceKeys). */
export type SyncableTableName = Exclude<
  LocalTableName,
  | 'meta'
  | 'deviceKeys'
  | 'carts'
  | 'syncOperations'
  | 'syncCheckpoints'
  | 'pendingUploads'
  | 'localAuditEvents'
>;

const ENTITY_TO_TABLE: Readonly<Record<string, SyncableTableName>> = {
  organization: 'organizations',
  organizations: 'organizations',
  branch: 'branches',
  branches: 'branches',
  member: 'members',
  members: 'members',
  role: 'roles',
  roles: 'roles',
  setting: 'settings',
  settings: 'settings',
  unit: 'units',
  units: 'units',
  taxrate: 'taxRates',
  taxrates: 'taxRates',
  tax_rate: 'taxRates',
  tax_rates: 'taxRates',
  category: 'productCategories',
  categories: 'productCategories',
  productcategory: 'productCategories',
  productcategories: 'productCategories',
  product_category: 'productCategories',
  product_categories: 'productCategories',
  product: 'products',
  products: 'products',
  productimage: 'productImages',
  productimages: 'productImages',
  product_image: 'productImages',
  product_images: 'productImages',
  variant: 'productVariants',
  variants: 'productVariants',
  productvariant: 'productVariants',
  productvariants: 'productVariants',
  product_variant: 'productVariants',
  product_variants: 'productVariants',
  productunit: 'productUnits',
  productunits: 'productUnits',
  product_unit: 'productUnits',
  product_units: 'productUnits',
  barcode: 'productBarcodes',
  barcodes: 'productBarcodes',
  productbarcode: 'productBarcodes',
  productbarcodes: 'productBarcodes',
  product_barcode: 'productBarcodes',
  product_barcodes: 'productBarcodes',
  price: 'productPrices',
  prices: 'productPrices',
  productprice: 'productPrices',
  productprices: 'productPrices',
  product_price: 'productPrices',
  product_prices: 'productPrices',
  customer: 'customers',
  customers: 'customers',
  customeraddress: 'customerAddresses',
  customeraddresses: 'customerAddresses',
  customer_address: 'customerAddresses',
  customer_addresses: 'customerAddresses',
  customertransaction: 'customerTransactions',
  customertransactions: 'customerTransactions',
  customer_transaction: 'customerTransactions',
  customer_transactions: 'customerTransactions',
  customerpayment: 'customerPayments',
  customerpayments: 'customerPayments',
  customer_payment: 'customerPayments',
  customer_payments: 'customerPayments',
  supplier: 'suppliers',
  suppliers: 'suppliers',
  suppliertransaction: 'supplierTransactions',
  suppliertransactions: 'supplierTransactions',
  supplier_transaction: 'supplierTransactions',
  supplier_transactions: 'supplierTransactions',
  supplierpayment: 'supplierPayments',
  supplierpayments: 'supplierPayments',
  supplier_payment: 'supplierPayments',
  supplier_payments: 'supplierPayments',
  sale: 'sales',
  sales: 'sales',
  saleitem: 'saleItems',
  saleitems: 'saleItems',
  sale_item: 'saleItems',
  sale_items: 'saleItems',
  salediscount: 'saleDiscounts',
  salediscounts: 'saleDiscounts',
  sale_discount: 'saleDiscounts',
  sale_discounts: 'saleDiscounts',
  salepayment: 'salePayments',
  salepayments: 'salePayments',
  sale_payment: 'salePayments',
  sale_payments: 'salePayments',
  salereturn: 'saleReturns',
  salereturns: 'saleReturns',
  sale_return: 'saleReturns',
  sale_returns: 'saleReturns',
  salereturnitem: 'saleReturnItems',
  salereturnitems: 'saleReturnItems',
  sale_return_item: 'saleReturnItems',
  sale_return_items: 'saleReturnItems',
  refund: 'refunds',
  refunds: 'refunds',
  inventory: 'inventory',
  inventorymovement: 'inventoryMovements',
  inventorymovements: 'inventoryMovements',
  inventory_movement: 'inventoryMovements',
  inventory_movements: 'inventoryMovements',
  stockadjustment: 'stockAdjustments',
  stockadjustments: 'stockAdjustments',
  stock_adjustment: 'stockAdjustments',
  stock_adjustments: 'stockAdjustments',
  stockadjustmentitem: 'stockAdjustmentItems',
  stockadjustmentitems: 'stockAdjustmentItems',
  stock_adjustment_item: 'stockAdjustmentItems',
  stock_adjustment_items: 'stockAdjustmentItems',
  stocktransfer: 'stockTransfers',
  stocktransfers: 'stockTransfers',
  stock_transfer: 'stockTransfers',
  stock_transfers: 'stockTransfers',
  stocktransferitem: 'stockTransferItems',
  stocktransferitems: 'stockTransferItems',
  stock_transfer_item: 'stockTransferItems',
  stock_transfer_items: 'stockTransferItems',
  purchase: 'purchases',
  purchases: 'purchases',
  purchaseitem: 'purchaseItems',
  purchaseitems: 'purchaseItems',
  purchase_item: 'purchaseItems',
  purchase_items: 'purchaseItems',
  purchasereceipt: 'purchaseReceipts',
  purchasereceipts: 'purchaseReceipts',
  purchase_receipt: 'purchaseReceipts',
  purchase_receipts: 'purchaseReceipts',
  purchasereceiptitem: 'purchaseReceiptItems',
  purchasereceiptitems: 'purchaseReceiptItems',
  purchase_receipt_item: 'purchaseReceiptItems',
  purchase_receipt_items: 'purchaseReceiptItems',
  purchasepayment: 'purchasePayments',
  purchasepayments: 'purchasePayments',
  purchase_payment: 'purchasePayments',
  purchase_payments: 'purchasePayments',
  expensecategory: 'expenseCategories',
  expensecategories: 'expenseCategories',
  expense_category: 'expenseCategories',
  expense_categories: 'expenseCategories',
  expense: 'expenses',
  expenses: 'expenses',
  cashsession: 'cashSessions',
  cashsessions: 'cashSessions',
  cash_session: 'cashSessions',
  cash_sessions: 'cashSessions',
  cashmovement: 'cashMovements',
  cashmovements: 'cashMovements',
  cash_movement: 'cashMovements',
  cash_movements: 'cashMovements',
  conflict: 'syncConflicts',
  conflicts: 'syncConflicts',
  syncconflict: 'syncConflicts',
  syncconflicts: 'syncConflicts',
  sync_conflict: 'syncConflicts',
  sync_conflicts: 'syncConflicts',
};

/** Canonical bootstrap order (OFFLINE_ARCHITECTURE.md §4). */
export const CANONICAL_BOOTSTRAP_TABLE_ORDER: readonly SyncableTableName[] = [
  'organizations',
  'branches',
  'settings',
  'roles',
  'members',
  'units',
  'taxRates',
  'productCategories',
  'products',
  'productImages',
  'productVariants',
  'productUnits',
  'productBarcodes',
  'productPrices',
  'expenseCategories',
  'customers',
  'customerAddresses',
  'suppliers',
  'inventory',
  'purchases',
  'purchaseItems',
  'cashSessions',
  'sales',
  'saleItems',
  'saleDiscounts',
  'salePayments',
  'saleReturns',
  'saleReturnItems',
  'refunds',
  'inventoryMovements',
  'customerTransactions',
  'customerPayments',
  'supplierTransactions',
  'supplierPayments',
  'stockAdjustments',
  'stockAdjustmentItems',
  'purchaseReceipts',
  'purchaseReceiptItems',
  'purchasePayments',
  'expenses',
  'cashMovements',
  'syncConflicts',
];

export function resolveEntityTable(entity: string): SyncableTableName | undefined {
  const normalized = entity.trim().toLowerCase();
  return ENTITY_TO_TABLE[normalized];
}

const STATE_OP_TABLE: Readonly<Partial<Record<OperationType, SyncableTableName>>> = {
  'customer.update': 'customers',
  'supplier.update': 'suppliers',
  'category.update': 'productCategories',
  'product.update': 'products',
  'variant.update': 'productVariants',
  'expenseCategory.update': 'expenseCategories',
  'purchase.update': 'purchases',
  'price.set': 'productPrices',
  'settings.update': 'settings',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matchesStateOpToRow(
  op: OutboxOperationRecord,
  tableName: SyncableTableName,
  rowId: string,
  row: LocalRecord,
): boolean {
  const targetTable = STATE_OP_TABLE[op.type];
  if (targetTable !== tableName) return false;
  if (op.entityId === rowId) return true;
  if (!isPlainObject(op.payload)) return false;

  if (typeof op.payload.id === 'string' && op.payload.id === rowId) {
    return true;
  }
  if (op.type === 'price.set') {
    return (
      op.payload.variantId === row.variantId &&
      op.payload.productUnitId === row.productUnitId &&
      op.payload.priceType === row.priceType &&
      (op.payload.branchId ?? null) === (row.branchId ?? null)
    );
  }
  if (op.type === 'settings.update') {
    const scope = op.payload.scope;
    const keyMatches = op.payload.key === row.key;
    if (!keyMatches) return false;
    if (scope === 'BRANCH') {
      return row.branchId === op.branchId;
    }
    return (row.branchId ?? null) === null;
  }
  return false;
}

/** Normalizes server projection fields so watermark helpers always see `serverQtyMilli` / `serverBalance`. */
export function normalizePulledRecord(
  tableName: SyncableTableName,
  raw: LocalRecord,
  id: string,
  lastSeq?: number,
): LocalRecord {
  const record: LocalRecord = {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : id,
  };
  if (lastSeq !== undefined) {
    record.lastSeq = lastSeq;
  }
  if (tableName === 'inventory') {
    if (typeof record.serverQtyMilli !== 'number' && typeof record.qtyMilli === 'number') {
      record.serverQtyMilli = record.qtyMilli;
    }
  }
  if (tableName === 'customers' || tableName === 'suppliers') {
    if (typeof record.serverBalance !== 'number' && typeof record.balance === 'number') {
      record.serverBalance = record.balance;
    }
  }
  return record;
}

export interface ApplyPullPageResult {
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly deletedByTable: Readonly<Record<string, number>>;
}

/**
 * Applies one pull page AND updates `syncCheckpoints('changes')` in ONE Dexie
 * transaction (SYNC_ENGINE.md §7 Rules 2–5).
 *
 * Inside the transaction, ONLY Dexie calls are awaited.
 */
export async function applyPullPageTransaction(
  db: PosDatabase,
  page: PullResponse,
  nowIso: string,
): Promise<ApplyPullPageResult> {
  const resolvedChanges: Array<{
    readonly change: PullChange;
    readonly tableName: SyncableTableName;
  }> = [];

  const tableSet = new Set<string>(['syncCheckpoints', 'syncOperations']);
  for (const change of page.changes) {
    const tableName = resolveEntityTable(change.entity);
    if (!tableName) continue;
    resolvedChanges.push({ change, tableName });
    tableSet.add(tableName);
    if (tableName === 'inventory') tableSet.add('inventoryMovements');
    if (tableName === 'customers') tableSet.add('customerTransactions');
    if (tableName === 'suppliers') tableSet.add('supplierTransactions');
  }

  const tables = Array.from(tableSet).map((name) => db.table(name));
  let appliedCount = 0;
  let skippedCount = 0;
  const deletedByTable: Record<string, number> = {};

  await db.transaction('rw', tables, async () => {
    const allOps = (await db.syncOperations.toArray()) as OutboxOperationRecord[];
    const unresolvedOps = allOps.filter(
      (op) => op.status === 'PENDING' || op.status === 'IN_FLIGHT' || op.status === 'BLOCKED',
    );

    for (const { change, tableName } of resolvedChanges) {
      const table = db.table<LocalRecord, string>(tableName);
      const incomingSeq =
        typeof change.data.lastSeq === 'number' ? change.data.lastSeq : change.seq;
      const existing = await table.get(change.id);

      // SYNC_ENGINE.md §7 Rule 3: skip a change whose lastSeq is lower than the local row's.
      if (existing && typeof existing.lastSeq === 'number' && incomingSeq < existing.lastSeq) {
        skippedCount += 1;
        continue;
      }

      if (change.action === 'DELETE') {
        await table.delete(change.id);
        deletedByTable[tableName] = (deletedByTable[tableName] ?? 0) + 1;
        appliedCount += 1;
        continue;
      }

      const normalized = normalizePulledRecord(tableName, change.data, change.id, incomingSeq);

      // SYNC_ENGINE.md §7 Rule 4: rebase unresolved local state operations in deviceSeq order.
      const matchingOps = unresolvedOps.filter((op) =>
        matchesStateOpToRow(op, tableName, change.id, normalized),
      );
      const finalRow =
        matchingOps.length > 0 ? rebaseStateRecord(normalized, matchingOps) : normalized;

      await table.put(finalRow);
      appliedCount += 1;

      // SYNC_ENGINE.md §7 Rule 5: confirm local ledger rows folded into this projection row.
      if (tableName === 'inventory') {
        const unconfirmed = await db.inventoryMovements.where('unconfirmed').equals(1).toArray();
        for (const mv of unconfirmed) {
          const sameVariant = mv.variantId === finalRow.variantId;
          const sameBranch = finalRow.branchId === undefined || mv.branchId === finalRow.branchId;
          const mvSeq = typeof mv.serverSeq === 'number' ? mv.serverSeq : null;
          if (sameVariant && sameBranch && isLedgerConfirmedByRow(mvSeq, incomingSeq)) {
            await db.inventoryMovements.update(String(mv.id), { unconfirmed: 0 });
          }
        }
      } else if (tableName === 'customers') {
        const unconfirmed = await db.customerTransactions.where('unconfirmed').equals(1).toArray();
        for (const tx of unconfirmed) {
          const txSeq = typeof tx.serverSeq === 'number' ? tx.serverSeq : null;
          if (tx.customerId === change.id && isLedgerConfirmedByRow(txSeq, incomingSeq)) {
            await db.customerTransactions.update(String(tx.id), { unconfirmed: 0 });
          }
        }
      } else if (tableName === 'suppliers') {
        const unconfirmed = await db.supplierTransactions.where('unconfirmed').equals(1).toArray();
        for (const tx of unconfirmed) {
          const txSeq = typeof tx.serverSeq === 'number' ? tx.serverSeq : null;
          if (tx.supplierId === change.id && isLedgerConfirmedByRow(txSeq, incomingSeq)) {
            await db.supplierTransactions.update(String(tx.id), { unconfirmed: 0 });
          }
        }
      }
    }

    // Write checkpoint in the SAME transaction (SYNC_ENGINE.md §7 Rule 2).
    await db.syncCheckpoints.put({
      stream: 'changes',
      cursor: page.nextCursor,
      updatedAt: nowIso,
    });
  });

  return { appliedCount, skippedCount, deletedByTable };
}
