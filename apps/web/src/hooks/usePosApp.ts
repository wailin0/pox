/**
 * React hooks facade over `services/` so NO component or feature view ever
 * imports Dexie, `@pos/local-db`, `@pos/sync-engine`, or `services/*` directly.
 */
import { translate, type TranslationParams } from '@pos/i18n';
import type { PaymentMethod, PriceType, VerificationStatus } from '@pos/validation';
import { useCallback, useEffect, useState } from 'react';
import type { AuthUserSession, LoginInput, RegisterOrgInput } from '../services/api-client';
import {
  adjustCustomerBalance,
  adjustInventory,
  adjustSupplierBalance,
  closeCashSession,
  completeSale,
  computeLocalReports,
  createCategory,
  createCustomer,
  createExpenseCategory,
  createProduct,
  createPurchase,
  createSupplier,
  formatBusinessDate,
  getFreshnessState,
  getOutboxCounts,
  listCashMovements,
  listCashSessions,
  listCategories,
  listCustomers,
  listExpenseCategories,
  listExpenses,
  listLocalConflicts,
  listLocalMembers,
  listLocalTaxRates,
  listLocalUnits,
  listOutbox,
  listPartyLedger,
  listPurchases,
  listSalesHistory,
  listStockMovements,
  listSuppliers,
  openCashSession,
  processReturn,
  receivePurchase,
  recordCashMovement,
  recordCustomerPayment,
  recordExpense,
  recordPurchasePayment,
  recordSupplierPayment,
  searchCatalog,
  setPrice,
  updateCustomer,
  updateLocalSetting,
  updateProduct,
  verifyPinOffline,
  voidExpense,
} from '../services/pos-service';
import { posRuntime } from '../services/runtime';
import type {
  BootstrapProgressView,
  CashMovementView,
  CashSessionView,
  CatalogItemView,
  CategoryView,
  CompleteSaleInput,
  CompletedSaleResult,
  CustomerView,
  ExpenseCategoryView,
  ExpenseView,
  LocalMemberView,
  LocalReportSummary,
  OutboxRowView,
  OutboxSummaryCounts,
  PartyLedgerEntryView,
  PinVerificationResult,
  ProcessReturnInput,
  PurchaseView,
  SaleHistoryRow,
  StockAdjustmentInput,
  StockMovementView,
  SupplierView,
} from '../types/pos';
import { usePosStore } from './usePosStore';

export type { AuthUserSession, LoginInput, RegisterOrgInput };

export function useT() {
  const locale = usePosStore((s) => s.locale);
  return useCallback(
    (key: string, params?: TranslationParams) => translate(locale, key, params),
    [locale],
  );
}

/** Boots the local workspace from IndexedDB on initial app mount. */
export function usePosBootstrapInit(): { readonly ready: boolean } {
  const [ready, setReady] = useState(false);
  const setWorkspace = usePosStore((s) => s.setWorkspace);
  const setSyncSnapshot = usePosStore((s) => s.setSyncSnapshot);
  const setFreshness = usePosStore((s) => s.setFreshness);
  const setActiveCashSession = usePosStore((s) => s.setActiveCashSession);

  useEffect(() => {
    let active = true;
    const unsub = posRuntime.subscribeSync((snap) => {
      if (active) setSyncSnapshot(snap);
    });

    void (async () => {
      try {
        const meta = await posRuntime.restoreWorkspace();
        if (!active) return;
        setWorkspace(meta);
        const db = posRuntime.getDb();
        if (db && meta) {
          const [freshness, sessions] = await Promise.all([
            getFreshnessState(db),
            listCashSessions(db),
          ]);
          if (!active) return;
          setFreshness(freshness);
          setActiveCashSession(sessions.find((s) => s.status === 'OPEN') ?? null);
        }
      } finally {
        if (active) setReady(true);
      }
    })();

    return () => {
      active = false;
      unsub();
    };
  }, [setWorkspace, setSyncSnapshot, setFreshness, setActiveCashSession]);

  return { ready };
}

/** Reactive query helper re-running whenever `dataVersion` increments. */
function useLocalQuery<T>(fetcher: () => Promise<T>, initial: T, deps: readonly unknown[] = []) {
  const dataVersion = usePosStore((s) => s.dataVersion);
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetcher();
      setData(next);
    } finally {
      setLoading(false);
    }
  }, [dataVersion, ...deps]);

  useEffect(() => {
    let active = true;
    void (async () => {
      setLoading(true);
      try {
        const next = await fetcher();
        if (active) setData(next);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [dataVersion, ...deps]);

  return { data, loading, reload };
}

function requireDb() {
  const db = posRuntime.getDb();
  if (!db) throw new Error('Workspace database is not ready');
  return db;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function useLocalMembers() {
  return useLocalQuery<LocalMemberView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listLocalMembers(db) : [];
  }, []);
}

export function useCatalog(query: string, categoryId: string | null) {
  return useLocalQuery<CatalogItemView[]>(
    async () => {
      const db = posRuntime.getDb();
      return db ? searchCatalog(db, query, categoryId) : [];
    },
    [],
    [query, categoryId],
  );
}

export function useCategories() {
  return useLocalQuery<CategoryView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listCategories(db) : [];
  }, []);
}

export function useSalesHistory(query: string) {
  return useLocalQuery<SaleHistoryRow[]>(
    async () => {
      const db = posRuntime.getDb();
      return db ? listSalesHistory(db, query) : [];
    },
    [],
    [query],
  );
}

export function useCustomers(query = '') {
  return useLocalQuery<CustomerView[]>(
    async () => {
      const db = posRuntime.getDb();
      return db ? listCustomers(db, query) : [];
    },
    [],
    [query],
  );
}

export function useSuppliers(query = '') {
  return useLocalQuery<SupplierView[]>(
    async () => {
      const db = posRuntime.getDb();
      return db ? listSuppliers(db, query) : [];
    },
    [],
    [query],
  );
}

export function useCashSessions() {
  return useLocalQuery<CashSessionView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listCashSessions(db) : [];
  }, []);
}

export function useCashMovements(sessionId?: string) {
  return useLocalQuery<CashMovementView[]>(
    async () => {
      const db = posRuntime.getDb();
      return db ? listCashMovements(db, sessionId) : [];
    },
    [],
    [sessionId],
  );
}

export function useStockMovements() {
  return useLocalQuery<StockMovementView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listStockMovements(db) : [];
  }, []);
}

export function usePurchases() {
  return useLocalQuery<PurchaseView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listPurchases(db) : [];
  }, []);
}

export function useExpenseCategories() {
  return useLocalQuery<ExpenseCategoryView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listExpenseCategories(db) : [];
  }, []);
}

export function useExpenses() {
  return useLocalQuery<ExpenseView[]>(async () => {
    const db = posRuntime.getDb();
    return db ? listExpenses(db) : [];
  }, []);
}

export function useLocalReports(fromDate: string, toDate: string) {
  return useLocalQuery<LocalReportSummary | null>(
    async () => {
      const db = posRuntime.getDb();
      return db ? computeLocalReports(db, fromDate, toDate) : null;
    },
    null,
    [fromDate, toDate],
  );
}

export function useOutboxStatus() {
  return useLocalQuery<{ rows: OutboxRowView[]; counts: OutboxSummaryCounts }>(
    async () => {
      const db = posRuntime.getDb();
      if (!db) {
        return {
          rows: [],
          counts: { PENDING: 0, IN_FLIGHT: 0, BLOCKED: 0, REJECTED: 0, QUARANTINED: 0, ACKED: 0 },
        };
      }
      const [rows, counts] = await Promise.all([listOutbox(db), getOutboxCounts(db)]);
      return { rows, counts };
    },
    {
      rows: [],
      counts: { PENDING: 0, IN_FLIGHT: 0, BLOCKED: 0, REJECTED: 0, QUARANTINED: 0, ACKED: 0 },
    },
  );
}

export function useLocalReferenceLists() {
  return useLocalQuery<{
    units: readonly { id: string; name: string; symbol: string; allowDecimal: boolean }[];
    taxRates: readonly { id: string; name: string; rateBp: number; isInclusive: boolean }[];
    conflicts: readonly Record<string, unknown>[];
  }>(
    async () => {
      const db = posRuntime.getDb();
      if (!db) return { units: [], taxRates: [], conflicts: [] };
      const [units, taxRates, conflicts] = await Promise.all([
        listLocalUnits(db),
        listLocalTaxRates(db),
        listLocalConflicts(db),
      ]);
      return { units, taxRates, conflicts };
    },
    { units: [], taxRates: [], conflicts: [] },
  );
}

// ---------------------------------------------------------------------------
// Actions facade (all local writes bump dataVersion & notify sync non-blocking)
// ---------------------------------------------------------------------------

export function usePosActions() {
  const bumpDataVersion = usePosStore((s) => s.bumpDataVersion);
  const setWorkspace = usePosStore((s) => s.setWorkspace);
  const setMember = usePosStore((s) => s.setMember);
  const setActiveCashSession = usePosStore((s) => s.setActiveCashSession);
  const setFreshness = usePosStore((s) => s.setFreshness);
  const setLocale = usePosStore((s) => s.setLocale);
  const setActiveRoute = usePosStore((s) => s.setActiveRoute);
  const pushToast = usePosStore((s) => s.pushToast);

  const afterWrite = useCallback(async () => {
    bumpDataVersion();
    posRuntime.notifyLocalWrite();
    const db = posRuntime.getDb();
    if (db) {
      const sessions = await listCashSessions(db);
      setActiveCashSession(sessions.find((s) => s.status === 'OPEN') ?? null);
    }
  }, [bumpDataVersion, setActiveCashSession]);

  return {
    todayBusinessDate: () => {
      const tz = usePosStore.getState().workspace?.branchTimeZone;
      return formatBusinessDate(Date.now(), tz);
    },

    // Onboarding & Auth
    launchDemoShop: async () => {
      const { meta, credentials } = await posRuntime.launchDemoWorkspace();
      setWorkspace(meta);
      const db = requireDb();
      const freshness = await getFreshnessState(db);
      setFreshness(freshness);
      bumpDataVersion();
      pushToast('Demo shop ready! Owner PIN: 123456 · Cashier PIN: 111111', 'success');
      return credentials;
    },

    registerOrganization: (input: RegisterOrgInput) => posRuntime.registerOrganization(input),
    loginUser: (input: LoginInput) => posRuntime.loginUser(input),

    registerDeviceAndBootstrap: async (
      input: Parameters<typeof posRuntime.registerDeviceAndBootstrap>[0],
      onProgress: (view: BootstrapProgressView) => void,
    ) => {
      const meta = await posRuntime.registerDeviceAndBootstrap(input, onProgress);
      setWorkspace(meta);
      const db = requireDb();
      setFreshness(await getFreshnessState(db));
      bumpDataVersion();
      return meta;
    },

    verifyPin: async (memberId: string, pin: string): Promise<PinVerificationResult> => {
      const db = requireDb();
      const res = await verifyPinOffline(db, memberId, pin);
      if (res.ok && res.member) {
        setMember(res.member);
        if (res.freshness) setFreshness(res.freshness);
        if (res.member.preferredLocale) setLocale(res.member.preferredLocale);
        setActiveRoute(res.member.roleName === 'OWNER' ? 'reports' : 'pos');
        const sessions = await listCashSessions(db);
        setActiveCashSession(sessions.find((s) => s.status === 'OPEN') ?? null);
      }
      return res;
    },

    verifySupervisorPin: async (memberId: string, pin: string): Promise<PinVerificationResult> => {
      const db = requireDb();
      return verifyPinOffline(db, memberId, pin);
    },

    lockScreen: () => setMember(null),

    // Sync & Backups
    syncNow: async () => {
      const snap = await posRuntime.triggerSync();
      bumpDataVersion();
      const db = posRuntime.getDb();
      if (db) setFreshness(await getFreshnessState(db));
      return snap;
    },

    exportBackup: async (passphrase: string) => {
      const file = await posRuntime.exportEncryptedBackup(passphrase);
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pos-backup-${file.header.deviceCode}-${file.header.exportedAt.slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast('Encrypted backup downloaded', 'success');
      return file;
    },

    importBackupFile: async (jsonText: string, passphrase: string) => {
      const parsed = JSON.parse(jsonText) as Parameters<typeof posRuntime.importEncryptedBackup>[0];
      const result = await posRuntime.importEncryptedBackup(parsed, passphrase);
      pushToast(`Decrypted ${result.operationCount} operations from backup`, 'success');
      return result;
    },

    resetDevice: async (confirmPendingCount: number, hasExportedBackup: boolean) => {
      await posRuntime.resetDevice(confirmPendingCount, hasExportedBackup);
      setMember(null);
      setWorkspace(null);
      setActiveCashSession(null);
    },

    // POS Sale & Returns
    completeSale: async (input: CompleteSaleInput): Promise<CompletedSaleResult> => {
      const db = requireDb();
      const res = await completeSale(db, input);
      await afterWrite();
      return res;
    },

    processReturn: async (input: ProcessReturnInput) => {
      const db = requireDb();
      const res = await processReturn(db, input);
      await afterWrite();
      return res;
    },

    // Cash
    openCashSession: async (openingFloat: number, actorMemberId: string) => {
      const db = requireDb();
      const session = await openCashSession(db, { openingFloat, actorMemberId });
      await afterWrite();
      return session;
    },
    recordCashMovement: async (input: {
      cashSessionId: string;
      type: 'CASH_IN' | 'CASH_OUT';
      amount: number;
      note: string;
      actorMemberId: string;
    }) => {
      const db = requireDb();
      await recordCashMovement(db, input);
      await afterWrite();
    },
    closeCashSession: async (input: {
      sessionId: string;
      countedAmount: number;
      note?: string;
      actorMemberId: string;
    }) => {
      const db = requireDb();
      const closed = await closeCashSession(db, input);
      await afterWrite();
      return closed;
    },

    // Catalog & Inventory
    createCategory: async (input: { name: string; nameAlt?: string; actorMemberId: string }) => {
      const db = requireDb();
      const res = await createCategory(db, input);
      await afterWrite();
      return res;
    },
    createProduct: async (input: Parameters<typeof createProduct>[1]) => {
      const db = requireDb();
      const res = await createProduct(db, input);
      await afterWrite();
      return res;
    },
    updateProduct: async (input: Parameters<typeof updateProduct>[1]) => {
      const db = requireDb();
      await updateProduct(db, input);
      await afterWrite();
    },
    setPrice: async (input: {
      variantId: string;
      productUnitId: string;
      priceType: PriceType;
      branchId: string | null;
      amount: number;
      actorMemberId: string;
    }) => {
      const db = requireDb();
      await setPrice(db, input);
      await afterWrite();
    },
    adjustInventory: async (input: StockAdjustmentInput) => {
      const db = requireDb();
      const res = await adjustInventory(db, input);
      await afterWrite();
      return res;
    },

    // Parties
    createCustomer: async (input: Parameters<typeof createCustomer>[1]) => {
      const db = requireDb();
      const res = await createCustomer(db, input);
      await afterWrite();
      return res;
    },
    updateCustomer: async (input: Parameters<typeof updateCustomer>[1]) => {
      const db = requireDb();
      await updateCustomer(db, input);
      await afterWrite();
    },
    recordCustomerPayment: async (input: {
      customerId: string;
      method: PaymentMethod;
      amount: number;
      verificationStatus: VerificationStatus;
      reference?: string;
      note?: string;
      cashSessionId: string | null;
      actorMemberId: string;
    }) => {
      const db = requireDb();
      await recordCustomerPayment(db, input);
      await afterWrite();
    },
    adjustCustomerBalance: async (input: Parameters<typeof adjustCustomerBalance>[1]) => {
      const db = requireDb();
      await adjustCustomerBalance(db, input);
      await afterWrite();
    },
    createSupplier: async (input: Parameters<typeof createSupplier>[1]) => {
      const db = requireDb();
      const res = await createSupplier(db, input);
      await afterWrite();
      return res;
    },
    recordSupplierPayment: async (input: Parameters<typeof recordSupplierPayment>[1]) => {
      const db = requireDb();
      await recordSupplierPayment(db, input);
      await afterWrite();
    },
    adjustSupplierBalance: async (input: Parameters<typeof adjustSupplierBalance>[1]) => {
      const db = requireDb();
      await adjustSupplierBalance(db, input);
      await afterWrite();
    },
    loadPartyLedger: async (
      kind: 'CUSTOMER' | 'SUPPLIER',
      partyId: string,
    ): Promise<PartyLedgerEntryView[]> => {
      const db = requireDb();
      return listPartyLedger(db, kind, partyId);
    },

    // Purchases & Expenses
    createPurchase: async (input: Parameters<typeof createPurchase>[1]) => {
      const db = requireDb();
      const res = await createPurchase(db, input);
      await afterWrite();
      return res;
    },
    receivePurchase: async (input: Parameters<typeof receivePurchase>[1]) => {
      const db = requireDb();
      await receivePurchase(db, input);
      await afterWrite();
    },
    recordPurchasePayment: async (input: Parameters<typeof recordPurchasePayment>[1]) => {
      const db = requireDb();
      await recordPurchasePayment(db, input);
      await afterWrite();
    },
    createExpenseCategory: async (input: Parameters<typeof createExpenseCategory>[1]) => {
      const db = requireDb();
      const res = await createExpenseCategory(db, input);
      await afterWrite();
      return res;
    },
    recordExpense: async (input: Parameters<typeof recordExpense>[1]) => {
      const db = requireDb();
      const res = await recordExpense(db, input);
      await afterWrite();
      return res;
    },
    voidExpense: async (input: Parameters<typeof voidExpense>[1]) => {
      const db = requireDb();
      await voidExpense(db, input);
      await afterWrite();
    },

    // Local Settings
    updateLocalSetting: async (input: Parameters<typeof updateLocalSetting>[1]) => {
      const db = requireDb();
      await updateLocalSetting(db, input);
      await afterWrite();
    },

    // Online Cloud API actions (Settings / Reports / Conflicts / Quarantine / Subscription)
    cloudApi: posRuntime.api,
  };
}
