import type { DiscountInput } from '@pos/domain';
import type { Locale } from '@pos/i18n';
import type { ReceiptData } from '@pos/printing';
import type { ToastItem, ToastVariant } from '@pos/ui';
import type { PriceType } from '@pos/validation';
import { create } from 'zustand';
import type {
  AppRoute,
  AppSyncSnapshot,
  CartLine,
  CashSessionView,
  CustomerView,
  FreshnessBannerState,
  HeldCart,
  MemberSession,
  WorkspaceMeta,
} from '../types/pos';

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Pre-generates a UUIDv7-compatible sale id for cart double-tap safety without importing Dexie. */
function generateCartSaleId(): string {
  const nowMs = Date.now();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  }
  bytes[0] = Math.floor(nowMs / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(nowMs / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(nowMs / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(nowMs / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(nowMs / 2 ** 8) & 0xff;
  bytes[5] = nowMs & 0xff;
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

export interface ReceiptModalState {
  readonly receipt: ReceiptData;
  readonly changeGiven?: number;
  readonly isReprint?: boolean;
}

export interface PosStoreState {
  locale: Locale;
  burmeseDigits: boolean;
  activeRoute: AppRoute;
  workspace: WorkspaceMeta | null;
  member: MemberSession | null;
  activeCashSession: CashSessionView | null;
  freshness: FreshnessBannerState | null;
  syncSnapshot: AppSyncSnapshot;
  syncDrawerOpen: boolean;
  dataVersion: number;

  // Cart state (saleId pre-assigned per OFFLINE_ARCHITECTURE §3.2)
  cartSaleId: string;
  cartLines: CartLine[];
  priceType: PriceType;
  selectedCustomer: CustomerView | null;
  orderDiscount: DiscountInput | null;
  cartNote: string;
  heldCarts: HeldCart[];

  // UI overlays
  toasts: ToastItem[];
  receiptModal: ReceiptModalState | null;

  // Actions
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  setBurmeseDigits: (enabled: boolean) => void;
  setActiveRoute: (route: AppRoute) => void;
  setWorkspace: (workspace: WorkspaceMeta | null) => void;
  setMember: (member: MemberSession | null) => void;
  setActiveCashSession: (session: CashSessionView | null) => void;
  setFreshness: (freshness: FreshnessBannerState | null) => void;
  setSyncSnapshot: (snapshot: AppSyncSnapshot) => void;
  setSyncDrawerOpen: (open: boolean) => void;
  bumpDataVersion: () => void;

  // Cart mutations
  addToCart: (line: Omit<CartLine, 'lineId'>) => void;
  updateLineQty: (lineId: string, qtyMilli: number) => void;
  setLineDiscount: (lineId: string, discount: DiscountInput | null) => void;
  removeCartLine: (lineId: string) => CartLine | null;
  restoreCartLine: (line: CartLine) => void;
  setPriceType: (priceType: PriceType) => void;
  setSelectedCustomer: (customer: CustomerView | null) => void;
  setOrderDiscount: (discount: DiscountInput | null) => void;
  setCartNote: (note: string) => void;
  clearCart: () => void;
  holdCurrentCart: (label?: string) => void;
  resumeHeldCart: (heldId: string) => void;
  discardHeldCart: (heldId: string) => void;

  // Toasts & Receipt modal
  pushToast: (message: string, variant?: ToastVariant, action?: ToastItem['action']) => void;
  dismissToast: (id: string) => void;
  openReceiptModal: (modal: ReceiptModalState) => void;
  closeReceiptModal: () => void;
}

const DEFAULT_SYNC_SNAPSHOT: AppSyncSnapshot = {
  status: 'OFFLINE',
  pendingCount: 0,
  rejectedCount: 0,
  quarantinedCount: 0,
  openConflictCount: 0,
  isSyncing: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : false,
  lastSyncedAt: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  pullPaused: false,
  upgradeRequired: false,
  accessRemoved: false,
  authRequired: false,
  syncEpoch: null,
};

export const usePosStore = create<PosStoreState>((set, get) => ({
  locale: 'en',
  burmeseDigits: false,
  activeRoute: 'pos',
  workspace: null,
  member: null,
  activeCashSession: null,
  freshness: null,
  syncSnapshot: DEFAULT_SYNC_SNAPSHOT,
  syncDrawerOpen: false,
  dataVersion: 0,

  cartSaleId: generateCartSaleId(),
  cartLines: [],
  priceType: 'RETAIL',
  selectedCustomer: null,
  orderDiscount: null,
  cartNote: '',
  heldCarts: [],

  toasts: [],
  receiptModal: null,

  setLocale: (locale) => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    set({ locale });
  },
  toggleLocale: () => {
    const next: Locale = get().locale === 'en' ? 'my' : 'en';
    if (typeof document !== 'undefined') {
      document.documentElement.lang = next;
    }
    set({ locale: next });
  },
  setBurmeseDigits: (burmeseDigits) => set({ burmeseDigits }),
  setActiveRoute: (activeRoute) => set({ activeRoute }),
  setWorkspace: (workspace) => set({ workspace }),
  setMember: (member) => set({ member }),
  setActiveCashSession: (activeCashSession) => set({ activeCashSession }),
  setFreshness: (freshness) => set({ freshness }),
  setSyncSnapshot: (syncSnapshot) => set({ syncSnapshot }),
  setSyncDrawerOpen: (syncDrawerOpen) => set({ syncDrawerOpen }),
  bumpDataVersion: () => set((s) => ({ dataVersion: s.dataVersion + 1 })),

  addToCart: (incoming) =>
    set((state) => {
      const existingIdx = state.cartLines.findIndex(
        (l) =>
          l.variantId === incoming.variantId &&
          l.productUnitId === incoming.productUnitId &&
          l.unitPrice === incoming.unitPrice,
      );
      if (existingIdx >= 0) {
        const next = [...state.cartLines];
        const curr = next[existingIdx]!;
        next[existingIdx] = {
          ...curr,
          qtyMilli: curr.qtyMilli + incoming.qtyMilli,
        };
        return { cartLines: next };
      }
      return {
        cartLines: [...state.cartLines, { ...incoming, lineId: randomId() }],
      };
    }),

  updateLineQty: (lineId, qtyMilli) =>
    set((state) => {
      if (qtyMilli <= 0) {
        return { cartLines: state.cartLines.filter((l) => l.lineId !== lineId) };
      }
      return {
        cartLines: state.cartLines.map((l) => (l.lineId === lineId ? { ...l, qtyMilli } : l)),
      };
    }),

  setLineDiscount: (lineId, lineDiscount) =>
    set((state) => ({
      cartLines: state.cartLines.map((l) => (l.lineId === lineId ? { ...l, lineDiscount } : l)),
    })),

  removeCartLine: (lineId) => {
    const found = get().cartLines.find((l) => l.lineId === lineId) ?? null;
    if (found) {
      set((state) => ({
        cartLines: state.cartLines.filter((l) => l.lineId !== lineId),
      }));
    }
    return found;
  },

  restoreCartLine: (line) =>
    set((state) => ({
      cartLines: [...state.cartLines, line],
    })),

  setPriceType: (priceType) => set({ priceType }),
  setSelectedCustomer: (selectedCustomer) => set({ selectedCustomer }),
  setOrderDiscount: (orderDiscount) => set({ orderDiscount }),
  setCartNote: (cartNote) => set({ cartNote }),

  clearCart: () =>
    set({
      cartSaleId: generateCartSaleId(),
      cartLines: [],
      selectedCustomer: null,
      orderDiscount: null,
      cartNote: '',
    }),

  holdCurrentCart: (label) => {
    const state = get();
    if (state.cartLines.length === 0) return;
    const held: HeldCart = {
      id: randomId(),
      saleId: state.cartSaleId,
      label: label?.trim() || state.selectedCustomer?.name || `Held #${state.heldCarts.length + 1}`,
      savedAt: new Date().toISOString(),
      customerId: state.selectedCustomer?.id ?? null,
      customerName: state.selectedCustomer?.name ?? null,
      priceType: state.priceType,
      orderDiscount: state.orderDiscount,
      lines: state.cartLines,
      note: state.cartNote,
    };
    set({
      heldCarts: [held, ...state.heldCarts],
      cartSaleId: generateCartSaleId(),
      cartLines: [],
      selectedCustomer: null,
      orderDiscount: null,
      cartNote: '',
    });
  },

  resumeHeldCart: (heldId) => {
    const state = get();
    const target = state.heldCarts.find((h) => h.id === heldId);
    if (!target) return;
    set({
      cartSaleId: target.saleId,
      cartLines: [...target.lines],
      priceType: target.priceType,
      orderDiscount: target.orderDiscount,
      cartNote: target.note,
      selectedCustomer: target.customerId
        ? {
            id: target.customerId,
            name: target.customerName ?? 'Customer',
            phone: null,
            note: null,
            creditLimit: null,
            displayedBalance: 0,
            version: 1,
          }
        : null,
      heldCarts: state.heldCarts.filter((h) => h.id !== heldId),
    });
  },

  discardHeldCart: (heldId) =>
    set((state) => ({
      heldCarts: state.heldCarts.filter((h) => h.id !== heldId),
    })),

  pushToast: (message, variant = 'neutral', action) =>
    set((state) => ({
      toasts: [
        ...state.toasts.slice(-4),
        {
          id: randomId(),
          message,
          variant,
          ...(action ? { action } : {}),
        },
      ],
    })),

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  openReceiptModal: (receiptModal) => set({ receiptModal }),
  closeReceiptModal: () => set({ receiptModal: null }),
}));
