import { finalReturnRoundingRefund, hasPermission, returnRefund } from '@pos/domain';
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
  type BadgeVariant,
} from '@pos/ui';
import type { PaymentMethod, VerificationStatus } from '@pos/validation';
import { Printer, RotateCcw, Search } from 'lucide-react';
import { useState } from 'react';
import { SupervisorPinModal } from '../../components/SupervisorPinModal';
import { usePosActions, useSalesHistory, useT } from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { SaleHistoryRow } from '../../types/pos';

function syncBadgeVariant(badge: SaleHistoryRow['syncBadge']): BadgeVariant {
  switch (badge) {
    case 'SYNCED':
      return 'success';
    case 'LOCAL':
      return 'info';
    case 'ATTENTION':
      return 'danger';
    case 'QUARANTINED':
      return 'warning';
  }
}

function syncBadgeLabel(badge: SaleHistoryRow['syncBadge']): string {
  switch (badge) {
    case 'SYNCED':
      return 'Sent';
    case 'LOCAL':
      return 'Saved on this device';
    case 'ATTENTION':
      return 'Needs attention';
    case 'QUARANTINED':
      return 'Sent for owner review';
  }
}

export function SalesHistoryView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const freshness = usePosStore((s) => s.freshness);
  const activeCashSession = usePosStore((s) => s.activeCashSession);
  const openReceiptModal = usePosStore((s) => s.openReceiptModal);
  const pushToast = usePosStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const { data: sales, loading } = useSalesHistory(query);
  const actions = usePosActions();

  // Return modal state
  const [returnTarget, setReturnTarget] = useState<SaleHistoryRow | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});
  const [restockFlags, setRestockFlags] = useState<Record<string, boolean>>({});
  const [reasonCode, setReasonCode] = useState('CUSTOMER_RETURN');
  const [returnNote, setReturnNote] = useState('');
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('CASH');
  const [verificationStatus, setVerificationStatus] =
    useState<VerificationStatus>('CASHIER_CONFIRMED');
  const [refundReference, setRefundReference] = useState('');
  const [creditReduction, setCreditReduction] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [supervisorOpen, setSupervisorOpen] = useState(false);
  const [approvedBy, setApprovedBy] = useState<string | undefined>(undefined);

  const canReturn = hasPermission(member?.permissions ?? [], 'sale.return');
  const restrictedOffline = freshness ? !freshness.privilegedActionsAllowed : false;

  const openReturnDialog = (sale: SaleHistoryRow) => {
    const initialQtys: Record<string, number> = {};
    const initialRestock: Record<string, boolean> = {};
    for (const item of sale.items) {
      const remaining = Math.max(0, item.qtyMilli - item.returnedQtyMilli);
      initialQtys[item.id] = remaining > 0 ? Math.min(1000, remaining) : 0;
      initialRestock[item.id] = true;
    }
    setReturnTarget(sale);
    setReturnQtys(initialQtys);
    setRestockFlags(initialRestock);
    setReasonCode('CUSTOMER_RETURN');
    setReturnNote('');
    setRefundMethod('CASH');
    setVerificationStatus('CASHIER_CONFIRMED');
    setRefundReference('');
    setCreditReduction(0);
    setApprovedBy(undefined);
  };

  const computeEstimatedRefund = (): number => {
    if (!returnTarget) return 0;
    let sum = 0;
    let isFinal = true;
    for (const item of returnTarget.items) {
      const qty = returnQtys[item.id] ?? 0;
      const remaining = Math.max(0, item.qtyMilli - item.returnedQtyMilli);
      if (qty > 0 && qty <= remaining) {
        sum += returnRefund(item.netTotal, item.qtyMilli, item.returnedQtyMilli, qty);
      }
      if (item.returnedQtyMilli + qty < item.qtyMilli) {
        isFinal = false;
      }
    }
    const rounding = finalReturnRoundingRefund(returnTarget.roundingAmount, isFinal);
    return Math.max(0, sum + rounding);
  };

  const estimatedTotal = computeEstimatedRefund();
  const netCashOrWalletRefund = Math.max(0, estimatedTotal - creditReduction);

  const executeReturn = async (approverId?: string) => {
    if (!returnTarget || !member) return;
    const selectedItems = returnTarget.items
      .filter((item) => (returnQtys[item.id] ?? 0) > 0)
      .map((item) => ({
        saleItemId: item.id,
        qtyMilli: returnQtys[item.id]!,
        restock: restockFlags[item.id] ?? true,
      }));
    if (selectedItems.length === 0) {
      pushToast('Select at least one item quantity to return', 'warning');
      return;
    }
    const resolvedApprover = approverId ?? approvedBy;
    setSubmitting(true);
    try {
      const res = await actions.processReturn({
        originalSaleId: returnTarget.id,
        reasonCode,
        ...(returnNote.trim() ? { note: returnNote.trim() } : {}),
        items: selectedItems,
        refundMethod,
        verificationStatus: refundMethod === 'CASH' ? 'NOT_REQUIRED' : verificationStatus,
        ...(refundReference.trim() ? { reference: refundReference.trim() } : {}),
        creditReduction,
        cashSessionId: activeCashSession?.id ?? null,
        ...(resolvedApprover ? { approvedByMemberId: resolvedApprover } : {}),
        actorMemberId: member.memberId,
      });
      pushToast(`Return ${res.returnNumber} recorded locally`, 'success');
      setReturnTarget(null);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Return failed', 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReturn = () => {
    if (!canReturn && !approvedBy) {
      setSupervisorOpen(true);
      return;
    }
    void executeReturn();
  };

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">{t('pos:salesHistory.title')}</h1>
          <p className="pos-text-caption">{t('pos:salesHistory.immutableNotice')}</p>
        </div>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('pos:salesHistory.searchPlaceholder')}
          leadingAddon={<Search size={18} />}
        />
      </div>

      <Card padding="none">
        <Table
          loading={loading}
          rows={sales}
          getRowKey={(r) => r.id}
          emptyState={
            <EmptyState
              title="No sales yet"
              description="Completed sales appear here immediately, even when offline."
            />
          }
          columns={[
            {
              key: 'receipt',
              header: t('pos:receipt.receiptNo'),
              render: (row) => (
                <div>
                  <div className="pos-text-body-strong">{row.receiptNumber}</div>
                  <div className="pos-text-caption">
                    {formatDateTime(row.occurredAt, locale, workspace?.branchTimeZone)}
                  </div>
                </div>
              ),
            },
            {
              key: 'customer',
              header: t('pos:receipt.customer'),
              render: (row) => row.customerName ?? t('pos:customer.walkIn'),
            },
            {
              key: 'total',
              header: t('pos:receipt.total'),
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
              key: 'returnStatus',
              header: t('pos:salesHistory.status'),
              render: (row) => (
                <div className="app-row-gap">
                  <Badge variant={row.returnStatus === 'NONE' ? 'neutral' : 'warning'}>
                    {t(`pos:salesHistory.returnStatus.${row.returnStatus}`)}
                  </Badge>
                  <Badge variant={syncBadgeVariant(row.syncBadge)}>
                    {syncBadgeLabel(row.syncBadge)}
                  </Badge>
                </div>
              ),
            },
            {
              key: 'actions',
              header: t('common:table.actions'),
              align: 'right',
              render: (row) => (
                <div className="app-row-gap app-justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    leftIcon={<Printer size={15} />}
                    onClick={() => openReceiptModal({ receipt: row.receipt, isReprint: true })}
                  >
                    {t('pos:receipt.reprint')}
                  </Button>
                  {row.returnStatus !== 'FULL' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={restrictedOffline}
                      leftIcon={<RotateCcw size={15} />}
                      onClick={() => openReturnDialog(row)}
                    >
                      {t('pos:returns.startReturn')}
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
        />
      </Card>

      <Dialog
        open={returnTarget !== null}
        onClose={() => setReturnTarget(null)}
        title={
          returnTarget
            ? `${t('pos:returns.title')} · ${returnTarget.receiptNumber}`
            : t('pos:returns.title')
        }
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReturnTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={submitting}
              disabled={estimatedTotal <= 0}
              onClick={handleConfirmReturn}
            >
              Refund{' '}
              <MoneyText
                amount={netCashOrWalletRefund}
                locale={locale}
                currencyCode={workspace?.currencyCode}
                burmeseDigits={burmeseDigits}
              />
            </Button>
          </>
        }
      >
        {returnTarget ? (
          <div className="app-stack-md">
            {!canReturn ? (
              <Alert variant="warning">
                Supervisor PIN approval is required to process returns.
              </Alert>
            ) : null}

            <div className="app-stack-sm">
              {returnTarget.items.map((item) => {
                const maxReturnable = Math.max(0, item.qtyMilli - item.returnedQtyMilli);
                const currentQty = returnQtys[item.id] ?? 0;
                return (
                  <div key={item.id} className="return-item-row">
                    <div>
                      <div className="pos-text-body-strong">{item.productName}</div>
                      <div className="pos-text-caption">
                        Sold: {formatQuantity(item.qtyMilli, locale)} {item.unitName} · Max
                        returnable: {formatQuantity(maxReturnable, locale)}
                      </div>
                    </div>
                    <div className="app-row-gap">
                      <Input
                        type="number"
                        min={0}
                        max={maxReturnable / 1000}
                        step="1"
                        value={String(currentQty / 1000)}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value) || 0);
                          const milli = Math.min(maxReturnable, Math.round(val * 1000));
                          setReturnQtys((prev) => ({ ...prev, [item.id]: milli }));
                        }}
                      />
                      <label className="app-checkbox">
                        <input
                          type="checkbox"
                          checked={restockFlags[item.id] ?? true}
                          onChange={(e) =>
                            setRestockFlags((prev) => ({ ...prev, [item.id]: e.target.checked }))
                          }
                        />
                        <span>Restock</span>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="app-grid-2">
              <Select
                label={t('pos:returns.reason')}
                value={reasonCode}
                onChange={(e) => setReasonCode(e.target.value)}
                options={[
                  { value: 'CUSTOMER_RETURN', label: 'Customer return' },
                  { value: 'DAMAGED', label: 'Damaged item' },
                  { value: 'WRONG_ITEM', label: 'Wrong item' },
                  { value: 'VOID', label: 'Full void' },
                ]}
              />
              <Select
                label={t('pos:returns.refundMethod')}
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}
                options={[
                  { value: 'CASH', label: t('common:paymentMethod.CASH') },
                  { value: 'KBZPAY', label: t('common:paymentMethod.KBZPAY') },
                  { value: 'WAVEPAY', label: t('common:paymentMethod.WAVEPAY') },
                  { value: 'BANK_TRANSFER', label: t('common:paymentMethod.BANK_TRANSFER') },
                ]}
              />
            </div>

            {refundMethod !== 'CASH' ? (
              <div className="app-grid-2">
                <Input
                  label={t('pos:payment.reference')}
                  value={refundReference}
                  onChange={(e) => setRefundReference(e.target.value)}
                />
                <label className="app-checkbox app-align-end">
                  <input
                    type="checkbox"
                    checked={verificationStatus === 'CASHIER_CONFIRMED'}
                    onChange={(e) =>
                      setVerificationStatus(e.target.checked ? 'CASHIER_CONFIRMED' : 'UNVERIFIED')
                    }
                  />
                  <span>I have sent/confirmed this transfer</span>
                </label>
              </div>
            ) : null}

            {returnTarget.customerId && returnTarget.creditAmount > 0 ? (
              <Input
                label={t('pos:returns.creditCustomer')}
                type="number"
                min={0}
                max={Math.min(estimatedTotal, returnTarget.creditAmount)}
                value={String(creditReduction)}
                onChange={(e) =>
                  setCreditReduction(
                    Math.min(estimatedTotal, Math.max(0, Math.trunc(Number(e.target.value) || 0))),
                  )
                }
              />
            ) : null}

            <Input
              label={t('common:table.notes')}
              value={returnNote}
              onChange={(e) => setReturnNote(e.target.value)}
            />

            <div className="receipt-summary-box">
              <div className="app-row-between">
                <span>{t('pos:returns.refundTotal')}</span>
                <MoneyText
                  amount={estimatedTotal}
                  size="title"
                  locale={locale}
                  currencyCode={workspace?.currencyCode}
                  burmeseDigits={burmeseDigits}
                />
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>

      <SupervisorPinModal
        open={supervisorOpen}
        onClose={() => setSupervisorOpen(false)}
        actionDescription={`Approve return for ${returnTarget?.receiptNumber ?? ''} (${estimatedTotal} Ks)`}
        requiredPermission="sale.return"
        onApproved={(id) => {
          setApprovedBy(id);
          void executeReturn(id);
        }}
      />
    </div>
  );
}
