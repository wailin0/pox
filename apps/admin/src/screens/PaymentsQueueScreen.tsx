import { formatDateTime, formatMoney, type Locale } from '@pos/i18n';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  EmptyState,
  MoneyText,
  Table,
  Tabs,
  type BadgeVariant,
  type TabItem,
  type TableColumn,
} from '@pos/ui';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCheck2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { useId, useState } from 'react';
import {
  AdminApiError,
  type PaymentStatus,
  type PaymentStatusFilter,
  type PlatformPayment,
} from '../api/client';
import { adminText, sharedText, translateApiError } from '../i18n/adminStrings';

export interface PaymentsQueueScreenProps {
  locale: Locale;
  payments: readonly PlatformPayment[];
  statusFilter: PaymentStatusFilter;
  onStatusFilterChange: (status: PaymentStatusFilter) => void;
  loading?: boolean | undefined;
  error?: string | null | undefined;
  onRefresh: () => void;
  onApprove: (paymentId: string) => Promise<void>;
  onReject: (paymentId: string, reason: string) => Promise<void>;
  initialSelectedPaymentId?: string | null | undefined;
}

function paymentStatusBadgeVariant(status: PaymentStatus): BadgeVariant {
  switch (status) {
    case 'APPROVED':
      return 'success';
    case 'REJECTED':
      return 'danger';
    case 'PENDING_REVIEW':
    default:
      return 'warning';
  }
}

export function PaymentsQueueScreen({
  locale,
  payments,
  statusFilter,
  onStatusFilterChange,
  loading = false,
  error = null,
  onRefresh,
  onApprove,
  onReject,
  initialSelectedPaymentId = null,
}: PaymentsQueueScreenProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedPaymentId);
  const [verifiedFunds, setVerifiedFunds] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectValidationError, setRejectValidationError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<'approve' | 'reject' | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const rejectReasonId = useId();
  const checklistId = useId();

  const selectedPayment = payments.find((item) => item.id === selectedId) ?? null;

  const openModal = (payment: PlatformPayment) => {
    setSelectedId(payment.id);
    setVerifiedFunds(false);
    setRejectReason('');
    setRejectValidationError(null);
    setModalError(null);
    setCopiedKey(false);
  };

  const closeModal = () => {
    if (actionBusy !== null) return;
    setSelectedId(null);
    setVerifiedFunds(false);
    setRejectReason('');
    setRejectValidationError(null);
    setModalError(null);
    setCopiedKey(false);
  };

  const handleCopyProofKey = async (key: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(key);
        setCopiedKey(true);
      }
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  const handleApprove = async () => {
    if (!selectedPayment || !verifiedFunds) return;
    setModalError(null);
    setActionBusy('approve');
    try {
      await onApprove(selectedPayment.id);
      setSelectedId(null);
      setVerifiedFunds(false);
      setRejectReason('');
    } catch (err) {
      if (err instanceof AdminApiError) {
        setModalError(translateApiError(locale, err.code));
      } else {
        setModalError(translateApiError(locale, 'UNKNOWN_ERROR'));
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleReject = async () => {
    if (!selectedPayment) return;
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      setRejectValidationError(adminText(locale, 'payments.rejectReasonRequired'));
      return;
    }
    setRejectValidationError(null);
    setModalError(null);
    setActionBusy('reject');
    try {
      await onReject(selectedPayment.id, trimmed);
      setSelectedId(null);
      setVerifiedFunds(false);
      setRejectReason('');
    } catch (err) {
      if (err instanceof AdminApiError) {
        setModalError(translateApiError(locale, err.code));
      } else {
        setModalError(translateApiError(locale, 'UNKNOWN_ERROR'));
      }
    } finally {
      setActionBusy(null);
    }
  };

  const filterTabs: readonly TabItem[] = [
    {
      id: 'PENDING_REVIEW',
      label: sharedText(locale, 'settings:subscription.paymentStatus.PENDING_REVIEW'),
    },
    {
      id: 'APPROVED',
      label: sharedText(locale, 'settings:subscription.paymentStatus.APPROVED'),
    },
    {
      id: 'REJECTED',
      label: sharedText(locale, 'settings:subscription.paymentStatus.REJECTED'),
    },
    {
      id: 'ALL',
      label: adminText(locale, 'payments.filterAll'),
    },
  ];

  const columns: readonly TableColumn<PlatformPayment>[] = [
    {
      key: 'organization',
      header: adminText(locale, 'payments.colOrganization'),
      render: (row) => (
        <div className="admin-cell-stack">
          <span className="admin-cell-primary">{row.organizationName}</span>
          <span className="admin-subtext admin-mono">{row.organizationId.slice(0, 8)}</span>
        </div>
      ),
    },
    {
      key: 'plan',
      header: adminText(locale, 'payments.colPlan'),
      render: (row) => (
        <div className="admin-cell-stack">
          <span className="admin-cell-primary">{row.planName}</span>
          <span className="admin-subtext">{row.planCode}</span>
        </div>
      ),
    },
    {
      key: 'months',
      header: adminText(locale, 'payments.colMonths'),
      numeric: true,
      render: (row) => adminText(locale, 'payments.monthsValue', { count: row.months }),
    },
    {
      key: 'method',
      header: adminText(locale, 'payments.colMethod'),
      render: (row) => (
        <Badge variant="info">
          {sharedText(locale, `settings:subscription.paymentMethod.${row.method}`)}
        </Badge>
      ),
    },
    {
      key: 'amount',
      header: adminText(locale, 'payments.colAmount'),
      numeric: true,
      render: (row) => {
        const isMismatch = row.amount !== row.expectedAmount;
        return (
          <div className={`admin-amount-cell${isMismatch ? ' admin-amount-mismatch' : ''}`}>
            <MoneyText
              amount={row.amount}
              locale={locale}
              as="strong"
              className={isMismatch ? 'admin-amount-mismatch-value' : undefined}
            />
            <span className="admin-subtext tabular-nums">
              {adminText(locale, 'payments.expectedLabel', {
                amount: formatMoney(row.expectedAmount, { locale }),
              })}
            </span>
            {isMismatch ? (
              <Badge variant="warning" icon={<AlertTriangle size={13} />}>
                {adminText(locale, 'payments.mismatchBadge')}
              </Badge>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'transactionRef',
      header: adminText(locale, 'payments.colReference'),
      render: (row) => <span className="admin-mono">{row.transactionRef}</span>,
    },
    {
      key: 'createdAt',
      header: adminText(locale, 'payments.colSubmittedAt'),
      render: (row) => (
        <span className="tabular-nums">{formatDateTime(row.createdAt, locale)}</span>
      ),
    },
    {
      key: 'status',
      header: adminText(locale, 'payments.colStatus'),
      render: (row) => (
        <Badge variant={paymentStatusBadgeVariant(row.status)}>
          {sharedText(locale, `settings:subscription.paymentStatus.${row.status}`)}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: sharedText(locale, 'common:table.actions'),
      align: 'right',
      render: (row) => (
        <Button
          size="sm"
          variant={row.status === 'PENDING_REVIEW' ? 'primary' : 'secondary'}
          onClick={(event) => {
            event.stopPropagation();
            openModal(row);
          }}
        >
          {row.status === 'PENDING_REVIEW'
            ? adminText(locale, 'payments.reviewButton')
            : sharedText(locale, 'common:actions.details')}
        </Button>
      ),
    },
  ];

  const isSelectedMismatch = selectedPayment
    ? selectedPayment.amount !== selectedPayment.expectedAmount
    : false;
  const isSelectedPending = selectedPayment?.status === 'PENDING_REVIEW';

  return (
    <section className="admin-section" aria-labelledby="admin-payments-heading">
      <div className="admin-page-header">
        <div>
          <h2 id="admin-payments-heading" className="admin-page-title">
            {adminText(locale, 'payments.title')}
          </h2>
          <p className="admin-page-subtitle">{adminText(locale, 'payments.subtitle')}</p>
        </div>

        <div className="admin-toolbar-right">
          <span className="admin-count">
            {adminText(locale, 'payments.countSummary', { count: payments.length })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw size={16} />}
            loading={loading}
            onClick={onRefresh}
          >
            {sharedText(locale, 'common:actions.refresh')}
          </Button>
        </div>
      </div>

      <Tabs
        items={filterTabs}
        value={statusFilter}
        onChange={(next) => onStatusFilterChange(next as PaymentStatusFilter)}
        ariaLabel={adminText(locale, 'payments.filterAriaLabel')}
      />

      {error ? <Alert variant="danger">{error}</Alert> : null}

      <Table
        columns={columns}
        rows={payments}
        getRowKey={(row) => row.id}
        onRowClick={openModal}
        loading={loading}
        caption={adminText(locale, 'payments.tableCaption')}
        emptyState={
          <EmptyState
            icon={<FileCheck2 size={32} />}
            title={adminText(locale, 'payments.emptyTitle')}
            description={adminText(locale, 'payments.emptyDescription')}
          />
        }
      />

      <Dialog
        open={selectedPayment !== null}
        onClose={closeModal}
        size="lg"
        title={adminText(locale, 'payments.modalTitle')}
        description={adminText(locale, 'payments.modalDescription')}
        closeLabel={sharedText(locale, 'common:actions.close')}
        footer={
          selectedPayment ? (
            <div className="admin-modal-footer">
              <Button
                variant="secondary"
                size="md"
                onClick={closeModal}
                disabled={actionBusy !== null}
              >
                {sharedText(locale, 'common:actions.close')}
              </Button>

              {isSelectedPending ? (
                <div className="admin-modal-footer-actions">
                  <Button
                    variant="danger"
                    size="md"
                    leftIcon={<XCircle size={18} />}
                    loading={actionBusy === 'reject'}
                    disabled={actionBusy === 'approve' || rejectReason.trim().length === 0}
                    onClick={handleReject}
                  >
                    {sharedText(locale, 'settings:admin.rejectPayment')}
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    leftIcon={<CheckCircle2 size={18} />}
                    loading={actionBusy === 'approve'}
                    disabled={actionBusy === 'reject' || !verifiedFunds}
                    onClick={handleApprove}
                  >
                    {sharedText(locale, 'settings:admin.approvePayment')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : undefined
        }
      >
        {selectedPayment ? (
          <div className="admin-modal-stack">
            {modalError ? <Alert variant="danger">{modalError}</Alert> : null}

            {isSelectedMismatch ? (
              <Alert variant="warning" title={adminText(locale, 'payments.mismatchWarningTitle')}>
                {adminText(locale, 'payments.mismatchWarningBody')}
              </Alert>
            ) : null}

            <div className="admin-detail-grid">
              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailOrg')}
                </span>
                <span className="admin-detail-value admin-cell-primary">
                  {selectedPayment.organizationName}
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailPlan')}
                </span>
                <span className="admin-detail-value">
                  {selectedPayment.planName} ({selectedPayment.planCode}) —{' '}
                  {adminText(locale, 'payments.monthsValue', { count: selectedPayment.months })}
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailMethod')}
                </span>
                <span className="admin-detail-value">
                  {sharedText(
                    locale,
                    `settings:subscription.paymentMethod.${selectedPayment.method}`,
                  )}
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailReference')}
                </span>
                <span className="admin-detail-value admin-mono">
                  {selectedPayment.transactionRef}
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailSubmittedAmount')}
                </span>
                <span className="admin-detail-value">
                  <MoneyText
                    amount={selectedPayment.amount}
                    locale={locale}
                    as="strong"
                    className={isSelectedMismatch ? 'admin-amount-mismatch-value' : undefined}
                  />
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailExpectedAmount')}
                </span>
                <span className="admin-detail-value">
                  <MoneyText amount={selectedPayment.expectedAmount} locale={locale} as="strong" />
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailSubmittedAt')}
                </span>
                <span className="admin-detail-value tabular-nums">
                  {formatDateTime(selectedPayment.createdAt, locale)}
                </span>
              </div>

              <div className="admin-detail-item">
                <span className="admin-detail-label">
                  {adminText(locale, 'payments.detailStatus')}
                </span>
                <span className="admin-detail-value">
                  <Badge variant={paymentStatusBadgeVariant(selectedPayment.status)}>
                    {sharedText(
                      locale,
                      `settings:subscription.paymentStatus.${selectedPayment.status}`,
                    )}
                  </Badge>
                </span>
              </div>

              {selectedPayment.reviewedAt ? (
                <div className="admin-detail-item">
                  <span className="admin-detail-label">
                    {adminText(locale, 'payments.detailReviewedAt')}
                  </span>
                  <span className="admin-detail-value tabular-nums">
                    {formatDateTime(selectedPayment.reviewedAt, locale)}
                  </span>
                </div>
              ) : null}

              {selectedPayment.rejectReason ? (
                <div className="admin-detail-item">
                  <span className="admin-detail-label">
                    {adminText(locale, 'payments.detailRejectReason')}
                  </span>
                  <span className="admin-detail-value">{selectedPayment.rejectReason}</span>
                </div>
              ) : null}
            </div>

            <div className="admin-proof-box">
              <span className="admin-detail-label">
                {adminText(locale, 'payments.proofKeyLabel')}
              </span>
              <div className="admin-proof-row">
                <code className="admin-proof-key admin-mono">{selectedPayment.proofObjectKey}</code>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={copiedKey ? <Check size={15} /> : <Copy size={15} />}
                  onClick={() => {
                    void handleCopyProofKey(selectedPayment.proofObjectKey);
                  }}
                >
                  {sharedText(locale, copiedKey ? 'common:actions.copied' : 'common:actions.copy')}
                </Button>
              </div>
            </div>

            {isSelectedPending ? (
              <>
                <Alert
                  variant="info"
                  title={adminText(locale, 'payments.verificationWarningTitle')}
                >
                  {adminText(locale, 'payments.verificationWarningBody')}
                </Alert>

                <label htmlFor={checklistId} className="admin-checklist">
                  <input
                    id={checklistId}
                    type="checkbox"
                    checked={verifiedFunds}
                    disabled={actionBusy !== null}
                    onChange={(event) => setVerifiedFunds(event.target.checked)}
                  />
                  <span className="admin-checklist-text">
                    {adminText(locale, 'payments.verificationChecklist')}
                  </span>
                </label>

                <div className="admin-reject-box">
                  <label htmlFor={rejectReasonId} className="pos-field-label">
                    {adminText(locale, 'payments.rejectReasonLabel')}
                  </label>
                  <textarea
                    id={rejectReasonId}
                    className="admin-textarea"
                    maxLength={500}
                    placeholder={adminText(locale, 'payments.rejectReasonPlaceholder')}
                    value={rejectReason}
                    disabled={actionBusy !== null}
                    onChange={(event) => {
                      setRejectReason(event.target.value);
                      if (rejectValidationError) {
                        setRejectValidationError(null);
                      }
                    }}
                  />
                  {rejectValidationError ? (
                    <p role="alert" className="pos-field-error">
                      {rejectValidationError}
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}
