/**
 * Device database: one IndexedDB database per organization, named `pos-{orgId}`
 * (DATABASE_SCHEMA.md §14). Durability is strict so a committed transaction
 * survives power loss before the "Saved" acknowledgement is shown.
 */
import { Dexie, type Table } from 'dexie';
import { applyMigrations, LOCAL_MIGRATIONS, type LocalMigration } from './migrations.js';
import type {
  DeviceKeyRecord,
  LocalAuditEventRecord,
  MetaRecord,
  MetaValueMap,
  PendingUploadRecord,
  SyncCheckpointRecord,
  SyncConflictRecord,
  SyncOperationRecord,
} from './records.js';

/** Business rows are camelCase DTOs plus local-only fields. */
export type LocalRecord = Record<string, unknown>;

export type LocalTableName =
  | 'meta'
  | 'deviceKeys'
  | 'organizations'
  | 'branches'
  | 'members'
  | 'roles'
  | 'settings'
  | 'units'
  | 'taxRates'
  | 'productCategories'
  | 'products'
  | 'productImages'
  | 'productVariants'
  | 'productUnits'
  | 'productBarcodes'
  | 'productPrices'
  | 'customers'
  | 'customerAddresses'
  | 'customerTransactions'
  | 'customerPayments'
  | 'suppliers'
  | 'supplierTransactions'
  | 'supplierPayments'
  | 'sales'
  | 'saleItems'
  | 'saleDiscounts'
  | 'salePayments'
  | 'saleReturns'
  | 'saleReturnItems'
  | 'refunds'
  | 'inventory'
  | 'inventoryMovements'
  | 'stockAdjustments'
  | 'stockAdjustmentItems'
  | 'stockTransfers'
  | 'stockTransferItems'
  | 'purchases'
  | 'purchaseItems'
  | 'purchaseReceipts'
  | 'purchaseReceiptItems'
  | 'purchasePayments'
  | 'expenseCategories'
  | 'expenses'
  | 'cashSessions'
  | 'cashMovements'
  | 'carts'
  | 'syncOperations'
  | 'syncCheckpoints'
  | 'syncConflicts'
  | 'pendingUploads'
  | 'localAuditEvents';

export function posDatabaseName(orgId: string): string {
  if (typeof orgId !== 'string' || orgId.trim().length === 0) {
    throw new RangeError('organizationId is required for the local database name');
  }
  return `pos-${orgId}`;
}

export interface PosDatabaseOptions {
  /** Override the database name. Production code always uses `pos-{orgId}`. */
  name?: string;
  /** Migration list. Tests use this to open an older or modified version. */
  migrations?: readonly LocalMigration[];
}

export class PosDatabase extends Dexie {
  constructor(orgId: string, options: PosDatabaseOptions = {}) {
    super(options.name ?? posDatabaseName(orgId), {
      chromeTransactionDurability: 'strict',
    });
    applyMigrations(this, options.migrations ?? LOCAL_MIGRATIONS);
  }

  get meta(): Table<MetaRecord, string> {
    return this.table('meta');
  }
  get deviceKeys(): Table<DeviceKeyRecord, string> {
    return this.table('deviceKeys');
  }
  get organizations(): Table<LocalRecord, string> {
    return this.table('organizations');
  }
  get branches(): Table<LocalRecord, string> {
    return this.table('branches');
  }
  get members(): Table<LocalRecord, string> {
    return this.table('members');
  }
  get roles(): Table<LocalRecord, string> {
    return this.table('roles');
  }
  get settings(): Table<LocalRecord, string> {
    return this.table('settings');
  }
  get units(): Table<LocalRecord, string> {
    return this.table('units');
  }
  get taxRates(): Table<LocalRecord, string> {
    return this.table('taxRates');
  }
  get productCategories(): Table<LocalRecord, string> {
    return this.table('productCategories');
  }
  get products(): Table<LocalRecord, string> {
    return this.table('products');
  }
  get productImages(): Table<LocalRecord, string> {
    return this.table('productImages');
  }
  get productVariants(): Table<LocalRecord, string> {
    return this.table('productVariants');
  }
  get productUnits(): Table<LocalRecord, string> {
    return this.table('productUnits');
  }
  get productBarcodes(): Table<LocalRecord, string> {
    return this.table('productBarcodes');
  }
  get productPrices(): Table<LocalRecord, string> {
    return this.table('productPrices');
  }
  get customers(): Table<LocalRecord, string> {
    return this.table('customers');
  }
  get customerAddresses(): Table<LocalRecord, string> {
    return this.table('customerAddresses');
  }
  get customerTransactions(): Table<LocalRecord, string> {
    return this.table('customerTransactions');
  }
  get customerPayments(): Table<LocalRecord, string> {
    return this.table('customerPayments');
  }
  get suppliers(): Table<LocalRecord, string> {
    return this.table('suppliers');
  }
  get supplierTransactions(): Table<LocalRecord, string> {
    return this.table('supplierTransactions');
  }
  get supplierPayments(): Table<LocalRecord, string> {
    return this.table('supplierPayments');
  }
  get sales(): Table<LocalRecord, string> {
    return this.table('sales');
  }
  get saleItems(): Table<LocalRecord, string> {
    return this.table('saleItems');
  }
  get saleDiscounts(): Table<LocalRecord, string> {
    return this.table('saleDiscounts');
  }
  get salePayments(): Table<LocalRecord, string> {
    return this.table('salePayments');
  }
  get saleReturns(): Table<LocalRecord, string> {
    return this.table('saleReturns');
  }
  get saleReturnItems(): Table<LocalRecord, string> {
    return this.table('saleReturnItems');
  }
  get refunds(): Table<LocalRecord, string> {
    return this.table('refunds');
  }
  get inventory(): Table<LocalRecord, string> {
    return this.table('inventory');
  }
  get inventoryMovements(): Table<LocalRecord, string> {
    return this.table('inventoryMovements');
  }
  get stockAdjustments(): Table<LocalRecord, string> {
    return this.table('stockAdjustments');
  }
  get stockAdjustmentItems(): Table<LocalRecord, string> {
    return this.table('stockAdjustmentItems');
  }
  get stockTransfers(): Table<LocalRecord, string> {
    return this.table('stockTransfers');
  }
  get stockTransferItems(): Table<LocalRecord, string> {
    return this.table('stockTransferItems');
  }
  get purchases(): Table<LocalRecord, string> {
    return this.table('purchases');
  }
  get purchaseItems(): Table<LocalRecord, string> {
    return this.table('purchaseItems');
  }
  get purchaseReceipts(): Table<LocalRecord, string> {
    return this.table('purchaseReceipts');
  }
  get purchaseReceiptItems(): Table<LocalRecord, string> {
    return this.table('purchaseReceiptItems');
  }
  get purchasePayments(): Table<LocalRecord, string> {
    return this.table('purchasePayments');
  }
  get expenseCategories(): Table<LocalRecord, string> {
    return this.table('expenseCategories');
  }
  get expenses(): Table<LocalRecord, string> {
    return this.table('expenses');
  }
  get cashSessions(): Table<LocalRecord, string> {
    return this.table('cashSessions');
  }
  get cashMovements(): Table<LocalRecord, string> {
    return this.table('cashMovements');
  }
  get carts(): Table<LocalRecord, string> {
    return this.table('carts');
  }
  get syncOperations(): Table<SyncOperationRecord, string> {
    return this.table('syncOperations');
  }
  get syncCheckpoints(): Table<SyncCheckpointRecord, string> {
    return this.table('syncCheckpoints');
  }
  get syncConflicts(): Table<SyncConflictRecord, string> {
    return this.table('syncConflicts');
  }
  get pendingUploads(): Table<PendingUploadRecord, string> {
    return this.table('pendingUploads');
  }
  get localAuditEvents(): Table<LocalAuditEventRecord, string> {
    return this.table('localAuditEvents');
  }
}

// ---------------------------------------------------------------------------
// Typed meta helpers
// ---------------------------------------------------------------------------

export async function getMeta<K extends keyof MetaValueMap>(
  db: PosDatabase,
  key: K,
): Promise<MetaValueMap[K] | undefined> {
  const record = await db.meta.get(key);
  return record === undefined ? undefined : (record.value as MetaValueMap[K]);
}

export async function setMeta<K extends keyof MetaValueMap>(
  db: PosDatabase,
  key: K,
  value: MetaValueMap[K],
): Promise<void> {
  await db.meta.put({ key, value });
}
