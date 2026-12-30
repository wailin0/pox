import { formatDateTime, formatQuantity } from '@pos/i18n';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Input,
  MoneyText,
  Select,
  Table,
  Tabs,
  normalizeBurmeseDigits,
} from '@pos/ui';
import type { PaymentMethod } from '@pos/validation';
import { ArrowDownLeft, ArrowUpRight, CheckCircle2, Plus, Trash2, Wallet } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  useCashMovements,
  useCashSessions,
  useCatalog,
  useExpenseCategories,
  useExpenses,
  usePosActions,
  usePurchases,
  useSuppliers,
  useT,
} from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { PurchaseView } from '../../types/pos';

export function FinanceView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const activeCashSession = usePosStore((s) => s.activeCashSession);
  const syncSnapshot = usePosStore((s) => s.syncSnapshot);
  const pushToast = usePosStore((s) => s.pushToast);

  const [tab, setTab] = useState<'cash' | 'purchases' | 'expenses'>('cash');

  const { data: cashSessions } = useCashSessions();
  const { data: cashMovements } = useCashMovements(activeCashSession?.id);
  const { data: purchases } = usePurchases();
  const { data: suppliers } = useSuppliers('');
  const { data: catalog } = useCatalog('', null);
  const { data: expenseCategories } = useExpenseCategories();
  const { data: expenses } = useExpenses();
  const actions = usePosActions();

  const [saving, setSaving] = useState(false);

  // Cash dialogs
  const [openDrawerModal, setOpenDrawerModal] = useState(false);
  const [openingFloatStr, setOpeningFloatStr] = useState('50000');

  const [moveModal, setMoveModal] = useState<'CASH_IN' | 'CASH_OUT' | null>(null);
  const [moveAmountStr, setMoveAmountStr] = useState('');
  const [moveNote, setMoveNote] = useState('');

  // Cash close (count BEFORE showing expected per UI_UX §5!)
  const [closeModal, setCloseModal] = useState(false);
  const [countedCashStr, setCountedCashStr] = useState('');
  const [closeStep, setCloseStep] = useState<'COUNT' | 'REVIEW'>('COUNT');
  const [closeNote, setCloseNote] = useState('');

  // Purchase dialogs
  const [poOpen, setPoOpen] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poVariantId, setPoVariantId] = useState('');
  const [poQtyStr, setPoQtyStr] = useState('10');
  const [poUnitCostStr, setPoUnitCostStr] = useState('');
  const [poNote, setPoNote] = useState('');

  const [payPoTarget, setPayPoTarget] = useState<PurchaseView | null>(null);
  const [poPayAmountStr, setPoPayAmountStr] = useState('');
  const [poPayMethod, setPoPayMethod] = useState<PaymentMethod>('CASH');

  // Expense dialogs
  const [expCatOpen, setExpCatOpen] = useState(false);
  const [expCatName, setExpCatName] = useState('');
  const [expOpen, setExpOpen] = useState(false);
  const [expCatId, setExpCatId] = useState('');
  const [expAmountStr, setExpAmountStr] = useState('');
  const [expMethod, setExpMethod] = useState<PaymentMethod>('CASH');
  const [expNote, setExpNote] = useState('');

  const handleOpenCash = async (e: FormEvent) => {
    e.preventDefault();
    if (!member) return;
    const floatAmt = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(openingFloatStr)) || 0));
    setSaving(true);
    try {
      await actions.openCashSession(floatAmt, member.memberId);
      setOpenDrawerModal(false);
      pushToast('Cash drawer opened', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleCashMove = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !activeCashSession || !moveModal) return;
    const amt = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(moveAmountStr)) || 0));
    if (amt <= 0) return;
    setSaving(true);
    try {
      await actions.recordCashMovement({
        cashSessionId: activeCashSession.id,
        type: moveModal,
        amount: amt,
        note: moveNote.trim() || moveModal,
        actorMemberId: member.memberId,
      });
      setMoveModal(null);
      setMoveAmountStr('');
      setMoveNote('');
      pushToast('Cash movement recorded', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleCloseCash = async () => {
    if (!member || !activeCashSession) return;
    const counted = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(countedCashStr)) || 0));
    setSaving(true);
    try {
      await actions.closeCashSession({
        sessionId: activeCashSession.id,
        countedAmount: counted,
        ...(closeNote.trim() ? { note: closeNote.trim() } : {}),
        actorMemberId: member.memberId,
      });
      setCloseModal(false);
      setCloseStep('COUNT');
      setCountedCashStr('');
      setCloseNote('');
      pushToast('Cash session closed and queued to sync', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePurchase = async (e: FormEvent) => {
    e.preventDefault();
    if (!member) return;
    const supplierId = poSupplierId || suppliers[0]?.id;
    const item = catalog.find((c) => c.variantId === (poVariantId || catalog[0]?.variantId));
    if (!supplierId || !item) return;
    const qtyMilli = Math.max(
      1000,
      Math.round((Number(normalizeBurmeseDigits(poQtyStr)) || 1) * 1000),
    );
    const unitCost = Math.max(
      0,
      Math.trunc(Number(normalizeBurmeseDigits(poUnitCostStr)) || item.standardCost || 0),
    );
    setSaving(true);
    try {
      await actions.createPurchase({
        supplierId,
        ...(poNote.trim() ? { note: poNote.trim() } : {}),
        items: [
          {
            variantId: item.variantId,
            productUnitId: item.productUnitId,
            unitFactorMilli: item.unitFactorMilli,
            orderedQuantityMilli: qtyMilli,
            unitCost,
          },
        ],
        actorMemberId: member.memberId,
      });
      setPoOpen(false);
      setPoNote('');
      pushToast('Purchase order created offline', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleReceiveAllPurchase = async (po: PurchaseView) => {
    if (!member) return;
    const remainingItems = po.items
      .map((i) => ({
        purchaseItemId: i.id,
        qtyMilli: Math.max(0, i.orderedQuantityMilli - i.receivedQuantityMilli),
        unitCost: i.unitCost,
      }))
      .filter((i) => i.qtyMilli > 0);
    if (remainingItems.length === 0) return;
    setSaving(true);
    try {
      await actions.receivePurchase({
        purchaseId: po.id,
        items: remainingItems,
        actorMemberId: member.memberId,
      });
      pushToast(`Goods received for ${po.purchaseNumber}`, 'success');
    } finally {
      setSaving(false);
    }
  };

  const handlePayPurchase = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !payPoTarget) return;
    const amount = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(poPayAmountStr)) || 0));
    if (amount <= 0) return;
    setSaving(true);
    try {
      await actions.recordPurchasePayment({
        purchaseId: payPoTarget.id,
        method: poPayMethod,
        amount,
        cashSessionId: activeCashSession?.id ?? null,
        actorMemberId: member.memberId,
      });
      setPayPoTarget(null);
      setPoPayAmountStr('');
      pushToast('Purchase payment recorded', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateExpenseCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !expCatName.trim()) return;
    setSaving(true);
    try {
      await actions.createExpenseCategory({
        name: expCatName.trim(),
        actorMemberId: member.memberId,
      });
      setExpCatName('');
      setExpCatOpen(false);
      pushToast('Expense category added', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleRecordExpense = async (e: FormEvent) => {
    e.preventDefault();
    if (!member) return;
    const categoryId = expCatId || expenseCategories[0]?.id;
    const amount = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(expAmountStr)) || 0));
    if (!categoryId || amount <= 0) return;
    setSaving(true);
    try {
      await actions.recordExpense({
        categoryId,
        amount,
        method: expMethod,
        ...(expNote.trim() ? { note: expNote.trim() } : {}),
        cashSessionId: activeCashSession?.id ?? null,
        actorMemberId: member.memberId,
      });
      setExpOpen(false);
      setExpAmountStr('');
      setExpNote('');
      pushToast('Expense saved locally', 'success');
    } finally {
      setSaving(false);
    }
  };

  const countedValue = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(countedCashStr)) || 0));
  const expectedCash = activeCashSession?.expectedAmount ?? 0;
  const variance = countedValue - expectedCash;

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">{t('finance:cash.title')} & Finance</h1>
          <p className="pos-text-caption">
            Cash drawer sessions, purchase orders, and shop expenses
          </p>
        </div>
      </div>

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'cash' | 'purchases' | 'expenses')}
        items={[
          {
            id: 'cash',
            label: t('finance:cash.title'),
            panel: (
              <div className="app-stack-md app-mt-md">
                {activeCashSession ? (
                  <Card
                    title={t('finance:cash.currentSession')}
                    subtitle={`Opened ${formatDateTime(activeCashSession.openedAt, locale, workspace?.branchTimeZone)} by ${activeCashSession.openedBy}`}
                    actions={<Badge variant="success">{t('finance:cashSessionStatus.OPEN')}</Badge>}
                  >
                    <div className="app-row-between app-wrap-gap">
                      <div>
                        <div className="pos-text-caption">{t('finance:cash.openingFloat')}</div>
                        <MoneyText
                          amount={activeCashSession.openingFloat}
                          size="title"
                          locale={locale}
                          currencyCode={workspace?.currencyCode}
                          burmeseDigits={burmeseDigits}
                        />
                      </div>
                      <div className="app-row-gap">
                        <Button
                          variant="secondary"
                          leftIcon={<ArrowDownLeft size={16} />}
                          onClick={() => setMoveModal('CASH_IN')}
                        >
                          {t('finance:cash.cashIn')}
                        </Button>
                        <Button
                          variant="secondary"
                          leftIcon={<ArrowUpRight size={16} />}
                          onClick={() => setMoveModal('CASH_OUT')}
                        >
                          {t('finance:cash.cashOut')}
                        </Button>
                        <Button
                          variant="danger"
                          onClick={() => {
                            setCloseStep('COUNT');
                            setCountedCashStr('');
                            setCloseModal(true);
                          }}
                        >
                          {t('finance:cash.closeSession')}
                        </Button>
                      </div>
                    </div>
                  </Card>
                ) : (
                  <Card>
                    <EmptyState
                      icon={<Wallet size={32} />}
                      title={t('finance:cash.noActiveSession')}
                      description="Open a cash drawer session with your starting float to track cash sales and payouts."
                      action={
                        <Button variant="primary" onClick={() => setOpenDrawerModal(true)}>
                          {t('finance:cash.openSession')}
                        </Button>
                      }
                    />
                  </Card>
                )}

                {activeCashSession ? (
                  <Card title={t('finance:cash.movementsHistory')} padding="none">
                    <Table
                      rows={cashMovements}
                      getRowKey={(m) => m.id}
                      columns={[
                        {
                          key: 'time',
                          header: 'Time',
                          render: (row) =>
                            formatDateTime(row.occurredAt, locale, workspace?.branchTimeZone),
                        },
                        {
                          key: 'type',
                          header: 'Type',
                          render: (row) => (
                            <Badge variant="neutral">
                              {t(`finance:cashMovementType.${row.type}`)}
                            </Badge>
                          ),
                        },
                        {
                          key: 'note',
                          header: t('common:table.notes'),
                          render: (row) => row.note ?? '—',
                        },
                        {
                          key: 'amount',
                          header: t('finance:cash.movementAmount'),
                          numeric: true,
                          render: (row) => (
                            <MoneyText
                              amount={row.amount}
                              showSign
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                            />
                          ),
                        },
                      ]}
                    />
                  </Card>
                ) : null}

                <Card title={t('finance:cash.sessions')} padding="none">
                  <Table
                    rows={cashSessions}
                    getRowKey={(s) => s.id}
                    columns={[
                      {
                        key: 'opened',
                        header: t('finance:cash.openedAt'),
                        render: (row) =>
                          formatDateTime(row.openedAt, locale, workspace?.branchTimeZone),
                      },
                      {
                        key: 'status',
                        header: t('common:table.status'),
                        render: (row) => (
                          <Badge variant={row.status === 'OPEN' ? 'success' : 'neutral'}>
                            {t(`finance:cashSessionStatus.${row.status}`)}
                          </Badge>
                        ),
                      },
                      {
                        key: 'expected',
                        header: t('finance:cash.expectedCash'),
                        numeric: true,
                        render: (row) =>
                          row.status === 'CLOSED' ? (
                            <MoneyText
                              amount={row.expectedAmount}
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                            />
                          ) : (
                            'In progress'
                          ),
                      },
                      {
                        key: 'counted',
                        header: t('finance:cash.countedCash'),
                        numeric: true,
                        render: (row) =>
                          row.countedAmount !== null ? (
                            <MoneyText
                              amount={row.countedAmount}
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                            />
                          ) : (
                            '—'
                          ),
                      },
                      {
                        key: 'diff',
                        header: t('finance:cash.variance'),
                        numeric: true,
                        render: (row) =>
                          row.difference !== null ? (
                            <MoneyText
                              amount={row.difference}
                              showSign
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                            />
                          ) : (
                            '—'
                          ),
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
          {
            id: 'purchases',
            label: t('finance:purchases.title'),
            panel: (
              <div className="app-stack-md app-mt-md">
                <div className="app-row-between">
                  <h2 className="pos-text-title">{t('finance:purchases.title')}</h2>
                  <Button
                    variant="primary"
                    leftIcon={<Plus size={16} />}
                    onClick={() => setPoOpen(true)}
                  >
                    {t('finance:purchases.newPurchase')}
                  </Button>
                </div>

                <Card padding="none">
                  <Table
                    rows={purchases}
                    getRowKey={(p) => p.id}
                    emptyState={
                      <EmptyState
                        title={t('finance:purchases.empty')}
                        description="Create a purchase order to receive stock and track supplier payables."
                      />
                    }
                    columns={[
                      {
                        key: 'po',
                        header: 'PO #',
                        render: (row) => (
                          <div>
                            <div className="pos-text-body-strong">{row.purchaseNumber}</div>
                            <div className="pos-text-caption">{row.supplierName}</div>
                          </div>
                        ),
                      },
                      {
                        key: 'status',
                        header: t('common:table.status'),
                        render: (row) => (
                          <Badge variant={row.status === 'RECEIVED' ? 'success' : 'info'}>
                            {t(`finance:purchaseStatus.${row.status}`)}
                          </Badge>
                        ),
                      },
                      {
                        key: 'total',
                        header: t('finance:purchases.total'),
                        numeric: true,
                        render: (row) => (
                          <MoneyText
                            amount={row.total}
                            locale={locale}
                            currencyCode={workspace?.currencyCode}
                            burmeseDigits={burmeseDigits}
                          />
                        ),
                      },
                      {
                        key: 'paid',
                        header: t('finance:purchases.paid'),
                        numeric: true,
                        render: (row) => (
                          <MoneyText
                            amount={row.paidTotal}
                            locale={locale}
                            currencyCode={workspace?.currencyCode}
                            burmeseDigits={burmeseDigits}
                          />
                        ),
                      },
                      {
                        key: 'actions',
                        header: t('common:table.actions'),
                        align: 'right',
                        render: (row) => (
                          <div className="app-row-gap app-justify-end">
                            {row.status !== 'RECEIVED' && row.status !== 'CANCELLED' ? (
                              <Button
                                size="sm"
                                variant="primary"
                                leftIcon={<CheckCircle2 size={14} />}
                                loading={saving}
                                onClick={() => void handleReceiveAllPurchase(row)}
                              >
                                {t('finance:purchases.receiveAll')}
                              </Button>
                            ) : null}
                            {row.paidTotal < row.total ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setPayPoTarget(row);
                                  setPoPayAmountStr(String(row.total - row.paidTotal));
                                }}
                              >
                                {t('finance:purchases.recordPayment')}
                              </Button>
                            ) : null}
                          </div>
                        ),
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
          {
            id: 'expenses',
            label: t('finance:expenses.title'),
            panel: (
              <div className="app-stack-md app-mt-md">
                <div className="app-row-between">
                  <h2 className="pos-text-title">{t('finance:expenses.title')}</h2>
                  <div className="app-row-gap">
                    <Button variant="secondary" onClick={() => setExpCatOpen(true)}>
                      {t('finance:expenseCategories.newCategory')}
                    </Button>
                    <Button
                      variant="primary"
                      leftIcon={<Plus size={16} />}
                      onClick={() => setExpOpen(true)}
                    >
                      {t('finance:expenses.newExpense')}
                    </Button>
                  </div>
                </div>

                <Card padding="none">
                  <Table
                    rows={expenses}
                    getRowKey={(e) => e.id}
                    emptyState={
                      <EmptyState
                        title={t('finance:expenses.empty')}
                        description="Record rent, utilities, and daily shop expenses offline."
                      />
                    }
                    columns={[
                      {
                        key: 'date',
                        header: t('finance:expenses.date'),
                        render: (row) =>
                          formatDateTime(row.occurredAt, locale, workspace?.branchTimeZone),
                      },
                      {
                        key: 'category',
                        header: t('finance:expenses.category'),
                        render: (row) => (
                          <div>
                            <div className="pos-text-body-strong">{row.categoryName}</div>
                            {row.note ? <div className="pos-text-caption">{row.note}</div> : null}
                          </div>
                        ),
                      },
                      {
                        key: 'method',
                        header: t('finance:expenses.method'),
                        render: (row) => t(`common:paymentMethod.${row.method}`),
                      },
                      {
                        key: 'amount',
                        header: t('finance:expenses.amount'),
                        numeric: true,
                        render: (row) => (
                          <div className="app-row-gap app-justify-end">
                            {row.voided ? <Badge variant="danger">Voided</Badge> : null}
                            <MoneyText
                              amount={row.amount}
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                            />
                          </div>
                        ),
                      },
                      {
                        key: 'actions',
                        header: t('common:table.actions'),
                        align: 'right',
                        render: (row) =>
                          !row.voided && member ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              leftIcon={<Trash2 size={14} />}
                              onClick={() => {
                                void actions
                                  .voidExpense({
                                    expenseId: row.id,
                                    reason: 'Voided by staff',
                                    cashSessionId: activeCashSession?.id ?? null,
                                    actorMemberId: member.memberId,
                                  })
                                  .then(() => pushToast('Expense voided', 'info'));
                              }}
                            >
                              Void
                            </Button>
                          ) : null,
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
        ]}
      />

      {/* Open Cash Drawer Modal */}
      <Dialog
        open={openDrawerModal}
        onClose={() => setOpenDrawerModal(false)}
        title={t('finance:cash.openSession')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpenDrawerModal(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="open-cash-form" variant="primary" loading={saving}>
              {t('finance:cash.openSession')}
            </Button>
          </>
        }
      >
        <form id="open-cash-form" className="app-stack-md" onSubmit={(e) => void handleOpenCash(e)}>
          <Input
            label={t('finance:cash.openingFloat')}
            inputMode="decimal"
            value={openingFloatStr}
            onChange={(e) => setOpeningFloatStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
        </form>
      </Dialog>

      {/* Cash In/Out Modal */}
      <Dialog
        open={moveModal !== null}
        onClose={() => setMoveModal(null)}
        title={moveModal === 'CASH_IN' ? t('finance:cash.cashIn') : t('finance:cash.cashOut')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setMoveModal(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="cash-move-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="cash-move-form" className="app-stack-md" onSubmit={(e) => void handleCashMove(e)}>
          <Input
            label={t('finance:cash.movementAmount')}
            inputMode="decimal"
            value={moveAmountStr}
            onChange={(e) => setMoveAmountStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Input
            label={t('finance:cash.movementReason')}
            value={moveNote}
            onChange={(e) => setMoveNote(e.target.value)}
            required
          />
        </form>
      </Dialog>

      {/* Close Cash Drawer Modal (Blind count BEFORE revealing expected) */}
      <Dialog
        open={closeModal}
        onClose={() => setCloseModal(false)}
        title={t('finance:cash.closeSession')}
        size="sm"
        footer={
          closeStep === 'COUNT' ? (
            <>
              <Button variant="secondary" onClick={() => setCloseModal(false)}>
                {t('common:actions.cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={countedCashStr.trim().length === 0}
                onClick={() => setCloseStep('REVIEW')}
              >
                Review Variance
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setCloseStep('COUNT')}>
                {t('common:actions.back')}
              </Button>
              <Button variant="danger" loading={saving} onClick={() => void handleCloseCash()}>
                Confirm Close Drawer
              </Button>
            </>
          )
        }
      >
        <div className="app-stack-md">
          {syncSnapshot.pendingCount > 0 ? (
            <Alert variant="warning">
              You have {syncSnapshot.pendingCount} unsynced operations. Remember to sync once online
              after closing cash.
            </Alert>
          ) : null}

          {closeStep === 'COUNT' ? (
            <Input
              label={t('finance:cash.countedCash')}
              hint="Count the cash in the drawer first, then review the expected balance."
              inputMode="decimal"
              value={countedCashStr}
              onChange={(e) => setCountedCashStr(normalizeBurmeseDigits(e.target.value))}
              required
            />
          ) : (
            <div className="app-stack-sm">
              <div className="receipt-summary-box app-stack-sm">
                <div className="app-row-between">
                  <span>{t('finance:cash.countedCash')}</span>
                  <MoneyText
                    amount={countedValue}
                    locale={locale}
                    currencyCode={workspace?.currencyCode}
                    burmeseDigits={burmeseDigits}
                  />
                </div>
                <div className="app-row-between">
                  <span>{t('finance:cash.expectedCash')}</span>
                  <MoneyText
                    amount={expectedCash}
                    locale={locale}
                    currencyCode={workspace?.currencyCode}
                    burmeseDigits={burmeseDigits}
                  />
                </div>
                <div className="app-row-between receipt-dashed app-pt-sm">
                  <strong>{t('finance:cash.variance')}</strong>
                  <MoneyText
                    amount={variance}
                    showSign
                    size="title"
                    locale={locale}
                    currencyCode={workspace?.currencyCode}
                    burmeseDigits={burmeseDigits}
                  />
                </div>
              </div>
              <Input
                label={t('common:table.notes')}
                value={closeNote}
                onChange={(e) => setCloseNote(e.target.value)}
              />
            </div>
          )}
        </div>
      </Dialog>

      {/* New Purchase Order Dialog */}
      <Dialog
        open={poOpen}
        onClose={() => setPoOpen(false)}
        title={t('finance:purchases.newPurchase')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPoOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="po-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="po-form" className="app-stack-md" onSubmit={(e) => void handleCreatePurchase(e)}>
          <Select
            label={t('finance:purchases.supplier')}
            value={poSupplierId || suppliers[0]?.id || ''}
            onChange={(e) => setPoSupplierId(e.target.value)}
            options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
          />
          <Select
            label="Product"
            value={poVariantId || catalog[0]?.variantId || ''}
            onChange={(e) => {
              setPoVariantId(e.target.value);
              const found = catalog.find((c) => c.variantId === e.target.value);
              if (found?.standardCost !== null && found?.standardCost !== undefined) {
                setPoUnitCostStr(String(found.standardCost));
              }
            }}
            options={catalog.map((c) => ({
              value: c.variantId,
              label: `${c.productName} (${formatQuantity(c.displayedStockMilli, locale)} ${c.unitName})`,
            }))}
          />
          <div className="app-grid-2">
            <Input
              label={t('finance:purchases.orderedQty')}
              inputMode="decimal"
              value={poQtyStr}
              onChange={(e) => setPoQtyStr(normalizeBurmeseDigits(e.target.value))}
              required
            />
            <Input
              label={t('finance:purchases.unitCost')}
              inputMode="decimal"
              value={poUnitCostStr}
              onChange={(e) => setPoUnitCostStr(normalizeBurmeseDigits(e.target.value))}
              required
            />
          </div>
          <Input
            label={t('common:table.notes')}
            value={poNote}
            onChange={(e) => setPoNote(e.target.value)}
          />
        </form>
      </Dialog>

      {/* Pay Purchase Dialog */}
      <Dialog
        open={payPoTarget !== null}
        onClose={() => setPayPoTarget(null)}
        title={`${t('finance:purchases.recordPayment')} · ${payPoTarget?.purchaseNumber ?? ''}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPayPoTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="po-pay-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="po-pay-form" className="app-stack-md" onSubmit={(e) => void handlePayPurchase(e)}>
          <Input
            label={t('parties:payment.amount')}
            inputMode="decimal"
            value={poPayAmountStr}
            onChange={(e) => setPoPayAmountStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Select
            label={t('parties:payment.method')}
            value={poPayMethod}
            onChange={(e) => setPoPayMethod(e.target.value as PaymentMethod)}
            options={[
              { value: 'CASH', label: t('common:paymentMethod.CASH') },
              { value: 'KBZPAY', label: t('common:paymentMethod.KBZPAY') },
              { value: 'WAVEPAY', label: t('common:paymentMethod.WAVEPAY') },
              { value: 'BANK_TRANSFER', label: t('common:paymentMethod.BANK_TRANSFER') },
            ]}
          />
        </form>
      </Dialog>

      {/* Expense Category Dialog */}
      <Dialog
        open={expCatOpen}
        onClose={() => setExpCatOpen(false)}
        title={t('finance:expenseCategories.newCategory')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setExpCatOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="exp-cat-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form
          id="exp-cat-form"
          className="app-stack-md"
          onSubmit={(e) => void handleCreateExpenseCategory(e)}
        >
          <Input
            label={t('finance:expenseCategories.name')}
            value={expCatName}
            onChange={(e) => setExpCatName(e.target.value)}
            required
          />
        </form>
      </Dialog>

      {/* Record Expense Dialog */}
      <Dialog
        open={expOpen}
        onClose={() => setExpOpen(false)}
        title={t('finance:expenses.newExpense')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setExpOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="exp-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="exp-form" className="app-stack-md" onSubmit={(e) => void handleRecordExpense(e)}>
          <Select
            label={t('finance:expenses.category')}
            value={expCatId || expenseCategories[0]?.id || ''}
            onChange={(e) => setExpCatId(e.target.value)}
            options={expenseCategories.map((c) => ({ value: c.id, label: c.name }))}
          />
          <Input
            label={t('finance:expenses.amount')}
            inputMode="decimal"
            value={expAmountStr}
            onChange={(e) => setExpAmountStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Select
            label={t('finance:expenses.method')}
            value={expMethod}
            onChange={(e) => setExpMethod(e.target.value as PaymentMethod)}
            options={[
              { value: 'CASH', label: t('common:paymentMethod.CASH') },
              { value: 'KBZPAY', label: t('common:paymentMethod.KBZPAY') },
              { value: 'WAVEPAY', label: t('common:paymentMethod.WAVEPAY') },
              { value: 'BANK_TRANSFER', label: t('common:paymentMethod.BANK_TRANSFER') },
            ]}
          />
          <Input
            label={t('finance:expenses.note')}
            value={expNote}
            onChange={(e) => setExpNote(e.target.value)}
          />
        </form>
      </Dialog>
    </div>
  );
}
