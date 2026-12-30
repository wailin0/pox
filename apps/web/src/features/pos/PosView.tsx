import {
  calculateSale,
  calculateSalePayments,
  isWithinCreditLimit,
  isWithinDiscountLimit,
  type DiscountInput,
  type PermissionCode,
} from '@pos/domain';
import { formatQuantity } from '@pos/i18n';
import { printReceipt, renderReceiptText, type PaperWidth } from '@pos/printing';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Input,
  MoneyText,
  NumericKeypad,
  Select,
  normalizeBurmeseDigits,
} from '@pos/ui';
import type { PaymentMethod, VerificationStatus } from '@pos/validation';
import {
  Minus,
  PauseCircle,
  Percent,
  PlayCircle,
  Plus,
  Printer,
  Search,
  Trash2,
  User,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SupervisorPinModal } from '../../components/SupervisorPinModal';
import {
  useCatalog,
  useCategories,
  useCustomers,
  usePosActions,
  useT,
} from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { CatalogItemView, CheckoutPaymentDraft } from '../../types/pos';

function randomPayId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function PosView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const activeCashSession = usePosStore((s) => s.activeCashSession);
  const setActiveRoute = usePosStore((s) => s.setActiveRoute);

  const cartSaleId = usePosStore((s) => s.cartSaleId);
  const cartLines = usePosStore((s) => s.cartLines);
  const priceType = usePosStore((s) => s.priceType);
  const selectedCustomer = usePosStore((s) => s.selectedCustomer);
  const orderDiscount = usePosStore((s) => s.orderDiscount);
  const heldCarts = usePosStore((s) => s.heldCarts);
  const receiptModal = usePosStore((s) => s.receiptModal);

  const addToCart = usePosStore((s) => s.addToCart);
  const updateLineQty = usePosStore((s) => s.updateLineQty);
  const setLineDiscount = usePosStore((s) => s.setLineDiscount);
  const removeCartLine = usePosStore((s) => s.removeCartLine);
  const restoreCartLine = usePosStore((s) => s.restoreCartLine);
  const setPriceType = usePosStore((s) => s.setPriceType);
  const setSelectedCustomer = usePosStore((s) => s.setSelectedCustomer);
  const setOrderDiscount = usePosStore((s) => s.setOrderDiscount);
  const clearCart = usePosStore((s) => s.clearCart);
  const holdCurrentCart = usePosStore((s) => s.holdCurrentCart);
  const resumeHeldCart = usePosStore((s) => s.resumeHeldCart);
  const discardHeldCart = usePosStore((s) => s.discardHeldCart);
  const pushToast = usePosStore((s) => s.pushToast);
  const openReceiptModal = usePosStore((s) => s.openReceiptModal);
  const closeReceiptModal = usePosStore((s) => s.closeReceiptModal);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null);
  const [flashedVariantId, setFlashedVariantId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const scanBufferRef = useRef<{ chars: string; lastKeyMs: number }>({ chars: '', lastKeyMs: 0 });

  const { data: categories } = useCategories();
  const { data: catalog } = useCatalog(searchQuery, selectedCategory);
  const { data: customers } = useCustomers('');
  const actions = usePosActions();

  // Modals state
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [heldModalOpen, setHeldModalOpen] = useState(false);
  const [discountModalTarget, setDiscountModalTarget] = useState<'ORDER' | string | null>(null);
  const [discountKind, setDiscountKind] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT');
  const [discountValueStr, setDiscountValueStr] = useState('');

  // Checkout state
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [tenderedStr, setTenderedStr] = useState('');
  const [walletConfirmed, setWalletConfirmed] = useState(true);
  const [walletRef, setWalletRef] = useState('');
  const [splitPayments, setSplitPayments] = useState<CheckoutPaymentDraft[]>([]);
  const [useCredit, setUseCredit] = useState(false);
  const [creditAmountStr, setCreditAmountStr] = useState('');
  const [completing, setCompleting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Supervisor approval state
  const [supervisorReq, setSupervisorReq] = useState<{
    description: string;
    permission?: PermissionCode;
    discountLimitBp?: number;
    onApproved: (approverId: string) => void;
  } | null>(null);

  // Receipt paper width toggle
  const [paperWidth, setPaperWidth] = useState<PaperWidth>('80mm');

  // Calculate live cart totals via @pos/domain
  const calculated = useMemo(() => {
    if (cartLines.length === 0) return null;
    try {
      return calculateSale(
        cartLines.map((l) => ({
          unitPrice: l.unitPrice,
          qtyMilli: l.qtyMilli,
          lineDiscount: l.lineDiscount,
          taxRateBp: l.taxRateBp,
          taxInclusive: l.taxInclusive,
        })),
        orderDiscount,
      );
    } catch {
      return null;
    }
  }, [cartLines, orderDiscount]);

  const totalDue = calculated?.totalBeforeRounding ?? 0;

  const handleSelectItem = (item: CatalogItemView) => {
    const chosenPrice =
      priceType === 'WHOLESALE' && item.wholesalePrice !== null
        ? item.wholesalePrice
        : item.retailPrice;
    if (chosenPrice === null) {
      pushToast(`"${item.productName}" has no price set yet.`, 'warning');
      return;
    }
    if (item.trackStock && item.displayedStockMilli <= 0) {
      pushToast(`Low/out of stock: ${item.productName} (will allow offline sale)`, 'warning');
    }
    addToCart({
      variantId: item.variantId,
      productUnitId: item.productUnitId,
      productName: item.productName,
      variantName: item.variantName,
      sku: item.sku,
      barcode: item.barcodes[0] ?? null,
      unitName: item.unitName,
      unitFactorMilli: item.unitFactorMilli,
      qtyMilli: 1000,
      unitPrice: chosenPrice,
      unitCostE4: item.standardCost !== null ? item.standardCost * 10_000 : null,
      lineDiscount: null,
      taxRateBp: item.taxRateBp,
      taxInclusive: item.taxInclusive,
    });
    setFlashedVariantId(item.variantId);
    window.setTimeout(() => setFlashedVariantId(null), 350);
  };

  // Keyboard shortcuts (F2 search, F4 customer, F6 discount, F8 hold, F9 pay) & barcode scanner wedge detection
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (event.key === 'F4') {
        event.preventDefault();
        setCustomerModalOpen(true);
        return;
      }
      if (event.key === 'F6' && cartLines.length > 0) {
        event.preventDefault();
        setDiscountModalTarget('ORDER');
        return;
      }
      if (event.key === 'F8' && cartLines.length > 0) {
        event.preventDefault();
        holdCurrentCart();
        pushToast('Cart held', 'info');
        return;
      }
      if (event.key === 'F9' && cartLines.length > 0 && !checkoutOpen) {
        event.preventDefault();
        openCheckout();
        return;
      }

      // Keyboard-wedge scanner detection using physical event.code (survives Burmese layout!)
      if (checkoutOpen || customerModalOpen || discountModalTarget !== null) return;
      const now = Date.now();
      const buf = scanBufferRef.current;
      if (now - buf.lastKeyMs > 55) {
        buf.chars = '';
      }
      buf.lastKeyMs = now;

      if (event.key === 'Enter' && buf.chars.length >= 6) {
        const scannedCode = buf.chars;
        buf.chars = '';
        event.preventDefault();
        const match = catalog.find((item) =>
          item.barcodes.some((bc) => bc.toLowerCase() === scannedCode.toLowerCase()),
        );
        if (match) {
          handleSelectItem(match);
          setSearchQuery('');
          setNotFoundBarcode(null);
        } else {
          setNotFoundBarcode(scannedCode);
        }
        return;
      }

      if (event.code.startsWith('Digit')) {
        buf.chars += event.code.slice(5);
      } else if (event.code.startsWith('Key')) {
        buf.chars += event.code.slice(3);
      } else if (event.code === 'Minus') {
        buf.chars += '-';
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cartLines.length, checkoutOpen, customerModalOpen, discountModalTarget, catalog]);

  const handleSearchEnter = () => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const exact = catalog.find(
      (i) =>
        i.barcodes.some((b) => b.toLowerCase() === trimmed.toLowerCase()) ||
        (i.sku && i.sku.toLowerCase() === trimmed.toLowerCase()),
    );
    if (exact) {
      handleSelectItem(exact);
      setSearchQuery('');
      setNotFoundBarcode(null);
    } else if (catalog.length === 1 && catalog[0]) {
      handleSelectItem(catalog[0]);
      setSearchQuery('');
      setNotFoundBarcode(null);
    } else if (catalog.length === 0) {
      setNotFoundBarcode(trimmed);
    }
  };

  const openCheckout = () => {
    if (cartLines.length === 0 || !calculated) return;
    setPayMethod('CASH');
    setTenderedStr(String(calculated.totalBeforeRounding));
    setWalletConfirmed(true);
    setWalletRef('');
    setSplitPayments([]);
    setUseCredit(false);
    setCreditAmountStr('0');
    setCheckoutError(null);
    setCheckoutOpen(true);
  };

  const splitSum = splitPayments.reduce((acc, p) => acc + p.amount, 0);
  const creditAmountVal = useCredit
    ? Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(creditAmountStr)) || 0))
    : 0;
  const remainingDue = Math.max(0, totalDue - splitSum - creditAmountVal);
  const tenderedVal = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(tenderedStr)) || 0));

  const livePaymentSummary = useMemo(() => {
    if (!calculated) return null;
    try {
      const nonCashSplit = splitPayments
        .filter((p) => p.method !== 'CASH')
        .reduce((a, p) => a + p.amount, 0);
      const currentIsCash = payMethod === 'CASH';
      const nonCashTotal = currentIsCash ? nonCashSplit : nonCashSplit + remainingDue;
      const cashTendered = currentIsCash ? tenderedVal : 0;
      return calculateSalePayments({
        totalBeforeRounding: calculated.totalBeforeRounding,
        nonCashTotal: Math.min(calculated.totalBeforeRounding, nonCashTotal),
        creditAmount: Math.min(calculated.totalBeforeRounding, creditAmountVal),
        cashTendered,
        cashRoundingUnit: workspace?.cashRoundingUnit ?? 0,
      });
    } catch {
      return null;
    }
  }, [
    calculated,
    splitPayments,
    payMethod,
    remainingDue,
    tenderedVal,
    creditAmountVal,
    workspace?.cashRoundingUnit,
  ]);

  const handleAddSplitLine = () => {
    const amount = Math.min(remainingDue, tenderedVal);
    if (amount <= 0) return;
    const verificationStatus: VerificationStatus =
      payMethod === 'CASH' ? 'NOT_REQUIRED' : walletConfirmed ? 'CASHIER_CONFIRMED' : 'UNVERIFIED';
    const nextLine: CheckoutPaymentDraft = {
      id: randomPayId(),
      method: payMethod,
      amount,
      ...(payMethod === 'CASH' ? { tendered: amount } : {}),
      verificationStatus,
      ...(walletRef.trim() ? { reference: walletRef.trim() } : {}),
    };
    const updated = [...splitPayments, nextLine];
    setSplitPayments(updated);
    const newRem = Math.max(0, totalDue - (splitSum + amount) - creditAmountVal);
    setTenderedStr(String(newRem));
    setWalletRef('');
  };

  const executeCompleteSale = async (approvals?: {
    discountApprovedBy?: string;
    creditApprovedBy?: string;
  }) => {
    if (!member || !calculated) return;
    setCheckoutError(null);

    if (creditAmountVal > 0 && !selectedCustomer) {
      setCheckoutError('Select a customer to put a balance on credit.');
      return;
    }

    const finalPayments: CheckoutPaymentDraft[] = [...splitPayments];
    if (remainingDue > 0) {
      if (payMethod === 'CASH') {
        const cashNeeded = livePaymentSummary?.cashAmount ?? remainingDue;
        if (tenderedVal < cashNeeded) {
          setCheckoutError(t('pos:payment.tenderTooLow'));
          return;
        }
        finalPayments.push({
          id: randomPayId(),
          method: 'CASH',
          amount: cashNeeded,
          tendered: tenderedVal,
          verificationStatus: 'NOT_REQUIRED',
        });
      } else {
        finalPayments.push({
          id: randomPayId(),
          method: payMethod,
          amount: remainingDue,
          verificationStatus: walletConfirmed ? 'CASHIER_CONFIRMED' : 'UNVERIFIED',
          ...(walletRef.trim() ? { reference: walletRef.trim() } : {}),
        });
      }
    }

    // Check discount limit & credit limit before committing
    const discountCheckInput = {
      lineGross: calculated.lines.map((l) => l.grossAmount),
      lineDiscounts: calculated.lines.map((l) => l.discountAmount),
      orderDiscountTotal: calculated.orderDiscountTotal,
    };
    const withinDiscount = isWithinDiscountLimit(member.discountLimitBp, discountCheckInput);
    if (!withinDiscount && !approvals?.discountApprovedBy) {
      setSupervisorReq({
        description: `Discount exceeds your ${member.discountLimitBp / 100}% role limit. Supervisor PIN required.`,
        permission: 'sale.discount',
        onApproved: (approverId) => {
          void executeCompleteSale({ ...approvals, discountApprovedBy: approverId });
        },
      });
      return;
    }

    if (creditAmountVal > 0 && selectedCustomer) {
      const withinCredit = isWithinCreditLimit(
        Math.max(0, selectedCustomer.displayedBalance),
        selectedCustomer.creditLimit,
        creditAmountVal,
      );
      if (!withinCredit && !approvals?.creditApprovedBy) {
        setSupervisorReq({
          description: `Credit sale of ${creditAmountVal} Ks exceeds ${selectedCustomer.name}'s credit limit (${selectedCustomer.creditLimit ?? 0} Ks).`,
          permission: 'customer.credit.manage',
          onApproved: (approverId) => {
            void executeCompleteSale({ ...approvals, creditApprovedBy: approverId });
          },
        });
        return;
      }
    }

    setCompleting(true);
    try {
      const res = await actions.completeSale({
        saleId: cartSaleId,
        priceType,
        customerId: selectedCustomer?.id ?? null,
        cashSessionId: activeCashSession?.id ?? null,
        lines: cartLines,
        orderDiscount,
        payments: finalPayments,
        creditAmount: creditAmountVal,
        ...(approvals?.discountApprovedBy
          ? { discountApprovedBy: approvals.discountApprovedBy }
          : {}),
        ...(approvals?.creditApprovedBy ? { creditApprovedBy: approvals.creditApprovedBy } : {}),
        actorMemberId: member.memberId,
        actorName: member.name,
        discountLimitBp: member.discountLimitBp,
      });

      setCheckoutOpen(false);
      clearCart();
      openReceiptModal({
        receipt: res.receipt,
        changeGiven: res.changeGiven,
      });
      pushToast(
        res.alreadySaved
          ? `Sale ${res.receiptNumber} already saved`
          : t('pos:receipt.savedOffline'),
        'success',
      );
    } catch (err) {
      setCheckoutError(
        `Sale NOT saved. ${err instanceof Error ? err.message : 'Storage write failed'}. Cart is preserved.`,
      );
    } finally {
      setCompleting(false);
    }
  };

  const applyDiscountModal = () => {
    const raw = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(discountValueStr)) || 0));
    const discount: DiscountInput | null =
      raw <= 0
        ? null
        : discountKind === 'PERCENT'
          ? { kind: 'PERCENT', value: Math.min(10_000, raw * 100) }
          : { kind: 'AMOUNT', value: raw };

    if (discountModalTarget === 'ORDER') {
      setOrderDiscount(discount);
    } else if (discountModalTarget) {
      setLineDiscount(discountModalTarget, discount);
    }
    setDiscountModalTarget(null);
    setDiscountValueStr('');
  };

  const quickCashAmounts = useMemo(() => {
    const exact = livePaymentSummary?.cashAmount ?? remainingDue;
    const candidates = [exact, 1000, 5000, 10000, 20000, 50000].filter(
      (amt, idx, arr) => amt >= exact && arr.indexOf(amt) === idx,
    );
    return candidates.slice(0, 4).map((amt) => ({
      amount: amt,
      label: amt === exact ? t('pos:payment.exactAmount') : amt.toLocaleString('en-US'),
    }));
  }, [livePaymentSummary?.cashAmount, remainingDue, t]);

  return (
    <div className="pos-layout">
      {/* Left: Search, Categories & Product Grid */}
      <section className="pos-catalog-pane">
        {!activeCashSession ? (
          <Alert
            variant="warning"
            action={
              <Button size="sm" variant="secondary" onClick={() => setActiveRoute('finance')}>
                {t('pos:shift.openDrawer')}
              </Button>
            }
          >
            {t('pos:shift.noOpenDrawerWarning')}
          </Alert>
        ) : null}

        <div className="pos-search-bar">
          <Input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setNotFoundBarcode(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSearchEnter();
              }
            }}
            placeholder={t('pos:screen.searchPlaceholder')}
            leadingAddon={<Search size={18} />}
            containerClassName="app-flex-1"
          />
          <Select
            aria-label={t('pos:cart.priceType')}
            value={priceType}
            onChange={(e) => setPriceType(e.target.value as 'RETAIL' | 'WHOLESALE')}
            options={[
              { value: 'RETAIL', label: t('pos:cart.retailPrice') },
              { value: 'WHOLESALE', label: t('pos:cart.wholesalePrice') },
            ]}
          />
        </div>

        {notFoundBarcode ? (
          <Alert
            variant="warning"
            title={t('pos:screen.barcodeNotFound', { barcode: notFoundBarcode })}
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setNotFoundBarcode(null);
                  setActiveRoute('catalog');
                }}
              >
                {t('products:screen.newProduct')}
              </Button>
            }
          >
            Check the barcode or create a new product offline.
          </Alert>
        ) : null}

        <div className="pos-category-bar" role="tablist" aria-label="Product categories">
          <button
            type="button"
            role="tab"
            aria-selected={selectedCategory === 'ALL'}
            className={`pos-cat-chip ${selectedCategory === 'ALL' ? 'pos-cat-chip--active' : ''}`}
            onClick={() => setSelectedCategory('ALL')}
          >
            {t('products:screen.allCategories')}
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={selectedCategory === cat.id}
              className={`pos-cat-chip ${selectedCategory === cat.id ? 'pos-cat-chip--active' : ''}`}
              onClick={() => setSelectedCategory(cat.id)}
            >
              {locale === 'my' && cat.nameAlt ? cat.nameAlt : cat.name}
            </button>
          ))}
        </div>

        <div className="pos-grid">
          {catalog.length === 0 ? (
            <EmptyState
              title="No products found"
              description="Try another search term or add a new product to your catalog."
              action={
                <Button variant="primary" onClick={() => setActiveRoute('catalog')}>
                  {t('products:screen.newProduct')}
                </Button>
              }
            />
          ) : (
            catalog
              .filter((item) => item.isActive)
              .map((item) => {
                const displayPrice =
                  priceType === 'WHOLESALE' && item.wholesalePrice !== null
                    ? item.wholesalePrice
                    : item.retailPrice;
                const isLow =
                  item.trackStock &&
                  item.lowStockThresholdMilli !== null &&
                  item.displayedStockMilli <= item.lowStockThresholdMilli &&
                  item.displayedStockMilli > 0;
                const isOut = item.trackStock && item.displayedStockMilli <= 0;

                return (
                  <button
                    key={item.variantId}
                    type="button"
                    className={`pos-tile ${flashedVariantId === item.variantId ? 'pos-tile--flash' : ''}`}
                    onClick={() => handleSelectItem(item)}
                  >
                    <div className="pos-tile-name">
                      {locale === 'my' && item.productNameAlt
                        ? item.productNameAlt
                        : item.productName}
                    </div>
                    {item.productNameAlt && locale === 'en' ? (
                      <div className="pos-text-caption">{item.productNameAlt}</div>
                    ) : null}
                    <div className="pos-tile-footer">
                      {displayPrice !== null ? (
                        <MoneyText
                          amount={displayPrice}
                          size="body"
                          locale={locale}
                          currencyCode={workspace?.currencyCode}
                          burmeseDigits={burmeseDigits}
                          className="pos-text-body-strong"
                        />
                      ) : (
                        <Badge variant="warning">No price</Badge>
                      )}
                      {item.trackStock ? (
                        <Badge variant={isOut ? 'danger' : isLow ? 'warning' : 'neutral'}>
                          {formatQuantity(item.displayedStockMilli, locale)} {item.unitName}
                        </Badge>
                      ) : null}
                    </div>
                  </button>
                );
              })
          )}
        </div>
      </section>

      {/* Right: Receipt-Style Cart Panel */}
      <aside className="pos-cart-pane" aria-label="Active sale cart">
        <div className="pos-cart-header">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<User size={15} />}
            onClick={() => setCustomerModalOpen(true)}
          >
            {selectedCustomer ? selectedCustomer.name : t('pos:customer.walkIn')}
          </Button>
          <div className="app-row-gap">
            {heldCarts.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<PlayCircle size={15} />}
                onClick={() => setHeldModalOpen(true)}
              >
                {t('pos:screen.heldCount', { count: heldCarts.length })}
              </Button>
            ) : null}
            {cartLines.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                title="Hold sale (F8)"
                leftIcon={<PauseCircle size={15} />}
                onClick={() => {
                  holdCurrentCart();
                  pushToast('Sale held', 'info');
                }}
              >
                {t('pos:screen.holdSale')}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="pos-cart-lines">
          {cartLines.length === 0 ? (
            <EmptyState
              title={t('pos:screen.emptyCart')}
              description={t('pos:screen.emptyCartHint')}
            />
          ) : (
            cartLines.map((line, idx) => {
              const calcLine = calculated?.lines[idx];
              return (
                <div key={line.lineId} className="pos-cart-line">
                  <div className="pos-cart-line-top">
                    <div>
                      <div className="pos-text-body-strong">{line.productName}</div>
                      <div className="pos-text-caption">
                        <MoneyText
                          amount={line.unitPrice}
                          locale={locale}
                          currencyCode={workspace?.currencyCode}
                          burmeseDigits={burmeseDigits}
                        />{' '}
                        × {formatQuantity(line.qtyMilli, locale)} {line.unitName}
                        {calcLine && calcLine.discountAmount > 0 ? (
                          <span>
                            {' '}
                            (-
                            <MoneyText
                              amount={calcLine.discountAmount}
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                            />
                            )
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <MoneyText
                      amount={calcLine?.netTotal ?? 0}
                      locale={locale}
                      currencyCode={workspace?.currencyCode}
                      burmeseDigits={burmeseDigits}
                      className="pos-text-body-strong"
                    />
                  </div>
                  <div className="pos-cart-line-controls">
                    <div className="app-row-gap">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label="Decrease quantity"
                        onClick={() => updateLineQty(line.lineId, line.qtyMilli - 1000)}
                      >
                        <Minus size={14} />
                      </Button>
                      <span className="pos-qty-pill tabular-nums">
                        {formatQuantity(line.qtyMilli, locale)}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label="Increase quantity"
                        onClick={() => updateLineQty(line.lineId, line.qtyMilli + 1000)}
                      >
                        <Plus size={14} />
                      </Button>
                    </div>
                    <div className="app-row-gap">
                      <Button
                        size="sm"
                        variant="ghost"
                        title={t('pos:discount.lineDiscount')}
                        onClick={() => {
                          setDiscountModalTarget(line.lineId);
                          setDiscountKind('AMOUNT');
                          setDiscountValueStr('');
                        }}
                      >
                        <Percent size={14} />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('pos:cart.removeItem')}
                        onClick={() => {
                          const removed = removeCartLine(line.lineId);
                          if (removed) {
                            pushToast(`Removed ${removed.productName}`, 'neutral', {
                              label: 'Undo',
                              onClick: () => restoreCartLine(removed),
                            });
                          }
                        }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="pos-cart-totals receipt-dashed">
          <div className="app-row-between pos-text-body">
            <span>{t('pos:cart.subtotal')}</span>
            <MoneyText
              amount={calculated?.subtotal ?? 0}
              locale={locale}
              currencyCode={workspace?.currencyCode}
              burmeseDigits={burmeseDigits}
            />
          </div>
          <div className="app-row-between pos-text-body">
            <button
              type="button"
              className="app-link-btn"
              disabled={cartLines.length === 0}
              onClick={() => {
                setDiscountModalTarget('ORDER');
                setDiscountKind('AMOUNT');
                setDiscountValueStr('');
              }}
            >
              {t('pos:cart.discount')} (F6)
            </button>
            <MoneyText
              amount={
                -((calculated?.lineDiscountTotal ?? 0) + (calculated?.orderDiscountTotal ?? 0))
              }
              locale={locale}
              currencyCode={workspace?.currencyCode}
              burmeseDigits={burmeseDigits}
            />
          </div>
          {(calculated?.taxTotal ?? 0) > 0 ? (
            <div className="app-row-between pos-text-caption">
              <span>{t('pos:cart.tax')}</span>
              <MoneyText
                amount={calculated?.taxTotal ?? 0}
                locale={locale}
                currencyCode={workspace?.currencyCode}
                burmeseDigits={burmeseDigits}
              />
            </div>
          ) : null}

          <div className="app-row-between receipt-dashed app-pt-sm">
            <span className="pos-text-title">{t('pos:cart.total')}</span>
            <MoneyText
              amount={totalDue}
              size="total"
              locale={locale}
              currencyCode={workspace?.currencyCode}
              burmeseDigits={burmeseDigits}
              aria-live="polite"
            />
          </div>

          <Button
            variant="pay"
            size="lg"
            fullWidth
            disabled={cartLines.length === 0 || !calculated}
            onClick={openCheckout}
          >
            Pay{' '}
            <MoneyText
              amount={totalDue}
              locale={locale}
              currencyCode={workspace?.currencyCode}
              burmeseDigits={burmeseDigits}
            />
          </Button>
        </div>
      </aside>

      {/* Checkout Dialog */}
      <Dialog
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title={t('pos:payment.title')}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCheckoutOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="pay"
              size="lg"
              loading={completing}
              onClick={() => void executeCompleteSale()}
            >
              {t('pos:payment.completeSale')}
            </Button>
          </>
        }
      >
        <div className="app-stack-md">
          {checkoutError ? <Alert variant="danger">{checkoutError}</Alert> : null}

          <div className="checkout-total-banner">
            <div>
              <div className="pos-text-caption">{t('pos:cart.total')}</div>
              <MoneyText
                amount={livePaymentSummary?.total ?? totalDue}
                size="total"
                locale={locale}
                currencyCode={workspace?.currencyCode}
                burmeseDigits={burmeseDigits}
              />
            </div>
            <div>
              <div className="pos-text-caption">Remaining</div>
              <MoneyText
                amount={remainingDue}
                size="title"
                locale={locale}
                currencyCode={workspace?.currencyCode}
                burmeseDigits={burmeseDigits}
              />
            </div>
          </div>

          <div className="payment-method-pills">
            {(['CASH', 'KBZPAY', 'WAVEPAY', 'BANK_TRANSFER', 'CARD'] as PaymentMethod[]).map(
              (m) => (
                <button
                  key={m}
                  type="button"
                  className={`pos-cat-chip ${payMethod === m ? 'pos-cat-chip--active' : ''}`}
                  onClick={() => {
                    setPayMethod(m);
                    setTenderedStr(String(remainingDue));
                  }}
                >
                  {t(`common:paymentMethod.${m}`)}
                </button>
              ),
            )}
          </div>

          {payMethod === 'CASH' ? (
            <div className="app-grid-2">
              <div className="app-stack-sm">
                <Input
                  label={t('pos:payment.amountTendered')}
                  inputMode="decimal"
                  value={tenderedStr}
                  onChange={(e) => setTenderedStr(normalizeBurmeseDigits(e.target.value))}
                />
                <div className="receipt-summary-box">
                  <div className="pos-text-caption">{t('pos:payment.changeDue')}</div>
                  <MoneyText
                    amount={livePaymentSummary?.changeGiven ?? 0}
                    size="change"
                    locale={locale}
                    currencyCode={workspace?.currencyCode}
                    burmeseDigits={burmeseDigits}
                  />
                </div>
                {remainingDue > 0 && tenderedVal > 0 && tenderedVal < remainingDue ? (
                  <Button variant="secondary" onClick={handleAddSplitLine}>
                    {t('pos:payment.addPayment')} (Split)
                  </Button>
                ) : null}
              </div>

              <NumericKeypad
                quickAmounts={quickCashAmounts}
                onQuickAmount={(amt) => setTenderedStr(String(amt))}
                onDigit={(d) => setTenderedStr((prev) => (prev === '0' ? d : prev + d))}
                onBackspace={() => setTenderedStr((prev) => prev.slice(0, -1))}
                onClear={() => setTenderedStr('')}
              />
            </div>
          ) : (
            <div className="app-stack-sm">
              <div className="app-grid-2">
                <Input
                  label={t('pos:payment.amountTendered')}
                  inputMode="decimal"
                  value={tenderedStr}
                  onChange={(e) => setTenderedStr(normalizeBurmeseDigits(e.target.value))}
                />
                <Input
                  label={t('pos:payment.reference')}
                  placeholder={t('pos:payment.referencePlaceholder')}
                  value={walletRef}
                  onChange={(e) => setWalletRef(e.target.value)}
                />
              </div>

              <label className="app-checkbox">
                <input
                  type="checkbox"
                  checked={walletConfirmed}
                  onChange={(e) => setWalletConfirmed(e.target.checked)}
                />
                <span>I have seen the payment on the shop&apos;s account (Cashier confirmed)</span>
              </label>

              {!walletConfirmed ? (
                <Alert variant="warning">
                  Will be recorded as <strong>Unverified</strong> on the receipt and reports.
                </Alert>
              ) : null}

              {tenderedVal > 0 && tenderedVal < remainingDue ? (
                <Button variant="secondary" onClick={handleAddSplitLine}>
                  {t('pos:payment.addPayment')} (Split)
                </Button>
              ) : null}
            </div>
          )}

          {splitPayments.length > 0 ? (
            <div className="app-stack-sm">
              <div className="pos-text-body-strong">{t('pos:payment.splitPayment')}</div>
              {splitPayments.map((sp) => (
                <div key={sp.id} className="app-row-between">
                  <span>
                    {t(`common:paymentMethod.${sp.method}`)}
                    {sp.verificationStatus === 'UNVERIFIED' ? ' (Unverified)' : ''}
                  </span>
                  <div className="app-row-gap">
                    <MoneyText
                      amount={sp.amount}
                      locale={locale}
                      currencyCode={workspace?.currencyCode}
                      burmeseDigits={burmeseDigits}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSplitPayments((prev) => prev.filter((p) => p.id !== sp.id))}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="app-divider-top app-pt-sm app-stack-sm">
            <label className="app-checkbox">
              <input
                type="checkbox"
                checked={useCredit}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setUseCredit(checked);
                  if (checked) {
                    setCreditAmountStr(String(remainingDue));
                  } else {
                    setCreditAmountStr('0');
                  }
                }}
              />
              <span>{t('pos:payment.creditSale')}</span>
            </label>
            {useCredit ? (
              <div className="app-grid-2">
                <Input
                  label="Credit amount"
                  inputMode="decimal"
                  value={creditAmountStr}
                  onChange={(e) => setCreditAmountStr(normalizeBurmeseDigits(e.target.value))}
                />
                {selectedCustomer ? (
                  <div className="pos-text-caption app-align-end">
                    {selectedCustomer.name} · Current balance:{' '}
                    <MoneyText
                      amount={selectedCustomer.displayedBalance}
                      locale={locale}
                      currencyCode={workspace?.currencyCode}
                    />
                    {selectedCustomer.creditLimit !== null ? (
                      <>
                        {' '}
                        / Limit:{' '}
                        <MoneyText
                          amount={selectedCustomer.creditLimit}
                          locale={locale}
                          currencyCode={workspace?.currencyCode}
                        />
                      </>
                    ) : null}
                  </div>
                ) : (
                  <Button variant="secondary" onClick={() => setCustomerModalOpen(true)}>
                    {t('pos:customer.select')}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </Dialog>

      {/* Receipt Preview Modal */}
      <Dialog
        open={receiptModal !== null}
        onClose={closeReceiptModal}
        title={t('pos:receipt.title')}
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              leftIcon={<Printer size={16} />}
              onClick={() => {
                if (receiptModal) {
                  printReceipt(
                    {
                      ...receiptModal.receipt,
                      isReprint: receiptModal.isReprint,
                      language: locale,
                    },
                    paperWidth,
                  );
                }
              }}
            >
              {t('pos:receipt.print')} ({paperWidth})
            </Button>
            <Button variant="primary" onClick={closeReceiptModal}>
              {t('pos:receipt.newSale')}
            </Button>
          </>
        }
      >
        {receiptModal ? (
          <div className="app-stack-md">
            {typeof receiptModal.changeGiven === 'number' && receiptModal.changeGiven > 0 ? (
              <div className="receipt-change-hero">
                <div className="pos-text-caption">{t('pos:payment.changeDue')}</div>
                <MoneyText
                  amount={receiptModal.changeGiven}
                  size="change"
                  locale={locale}
                  currencyCode={workspace?.currencyCode}
                  burmeseDigits={burmeseDigits}
                />
              </div>
            ) : null}

            <div className="app-row-between">
              <Badge variant={receiptModal.receipt.savedLocallyOnly ? 'info' : 'success'}>
                {receiptModal.receipt.savedLocallyOnly ? 'Saved on this device' : 'Synced'}
              </Badge>
              <div className="app-row-gap">
                <Button
                  size="sm"
                  variant={paperWidth === '58mm' ? 'primary' : 'secondary'}
                  onClick={() => setPaperWidth('58mm')}
                >
                  58mm
                </Button>
                <Button
                  size="sm"
                  variant={paperWidth === '80mm' ? 'primary' : 'secondary'}
                  onClick={() => setPaperWidth('80mm')}
                >
                  80mm
                </Button>
              </div>
            </div>

            <pre className="receipt-preview-pre">
              {renderReceiptText(
                {
                  ...receiptModal.receipt,
                  isReprint: receiptModal.isReprint,
                  language: locale,
                },
                paperWidth,
              )}
            </pre>
          </div>
        ) : null}
      </Dialog>

      {/* Customer Picker Dialog */}
      <Dialog
        open={customerModalOpen}
        onClose={() => setCustomerModalOpen(false)}
        title={t('pos:customer.select')}
        size="sm"
      >
        <div className="app-stack-sm">
          <Button
            variant="secondary"
            fullWidth
            onClick={() => {
              setSelectedCustomer(null);
              setCustomerModalOpen(false);
            }}
          >
            {t('pos:customer.walkIn')}
          </Button>
          {customers.map((c) => (
            <button
              key={c.id}
              type="button"
              className="list-pick-row"
              onClick={() => {
                setSelectedCustomer(c);
                setCustomerModalOpen(false);
              }}
            >
              <div>
                <div className="pos-text-body-strong">{c.name}</div>
                <div className="pos-text-caption">{c.phone ?? 'No phone'}</div>
              </div>
              <MoneyText
                amount={c.displayedBalance}
                locale={locale}
                currencyCode={workspace?.currencyCode}
              />
            </button>
          ))}
        </div>
      </Dialog>

      {/* Held Carts Dialog */}
      <Dialog
        open={heldModalOpen}
        onClose={() => setHeldModalOpen(false)}
        title={t('pos:screen.heldSales')}
        size="sm"
      >
        <div className="app-stack-sm">
          {heldCarts.length === 0 ? (
            <p className="pos-text-caption">No held sales.</p>
          ) : (
            heldCarts.map((h) => (
              <div key={h.id} className="outbox-row">
                <div>
                  <div className="pos-text-body-strong">{h.label}</div>
                  <div className="pos-text-caption">{h.lines.length} items</div>
                </div>
                <div className="app-row-gap">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      resumeHeldCart(h.id);
                      setHeldModalOpen(false);
                    }}
                  >
                    {t('pos:screen.resumeSale')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => discardHeldCart(h.id)}>
                    {t('pos:screen.discardHeldSale')}
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </Dialog>

      {/* Discount Dialog */}
      <Dialog
        open={discountModalTarget !== null}
        onClose={() => setDiscountModalTarget(null)}
        title={
          discountModalTarget === 'ORDER'
            ? t('pos:discount.saleDiscount')
            : t('pos:discount.lineDiscount')
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDiscountModalTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="primary" onClick={applyDiscountModal}>
              {t('pos:discount.apply')}
            </Button>
          </>
        }
      >
        <div className="app-stack-md">
          <Select
            label="Discount type"
            value={discountKind}
            onChange={(e) => setDiscountKind(e.target.value as 'AMOUNT' | 'PERCENT')}
            options={[
              { value: 'AMOUNT', label: t('pos:discount.amount') },
              { value: 'PERCENT', label: t('pos:discount.percent') },
            ]}
          />
          <Input
            label={discountKind === 'PERCENT' ? 'Percent (0 - 100)' : 'Amount (Ks)'}
            inputMode="decimal"
            value={discountValueStr}
            onChange={(e) => setDiscountValueStr(normalizeBurmeseDigits(e.target.value))}
          />
        </div>
      </Dialog>

      {/* Supervisor Approval Modal */}
      {supervisorReq ? (
        <SupervisorPinModal
          open={true}
          onClose={() => setSupervisorReq(null)}
          actionDescription={supervisorReq.description}
          {...(supervisorReq.permission ? { requiredPermission: supervisorReq.permission } : {})}
          {...(supervisorReq.discountLimitBp !== undefined
            ? { requiredDiscountLimitBp: supervisorReq.discountLimitBp }
            : {})}
          onApproved={(approverId) => {
            const cb = supervisorReq.onApproved;
            setSupervisorReq(null);
            cb(approverId);
          }}
        />
      ) : null}
    </div>
  );
}
