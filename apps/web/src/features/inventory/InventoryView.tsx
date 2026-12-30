import { formatDateTime, formatQuantity } from '@pos/i18n';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Input,
  Select,
  Table,
  Tabs,
  normalizeBurmeseDigits,
} from '@pos/ui';
import type { StockAdjustmentReasonCode } from '@pos/validation';
import { ClipboardList, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useCatalog, usePosActions, useStockMovements, useT } from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { CatalogItemView } from '../../types/pos';

export function InventoryView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const freshness = usePosStore((s) => s.freshness);
  const syncSnapshot = usePosStore((s) => s.syncSnapshot);
  const pushToast = usePosStore((s) => s.pushToast);

  const [tab, setTab] = useState<'levels' | 'movements'>('levels');
  const [query, setQuery] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const { data: catalog, loading } = useCatalog(query, null);
  const { data: movements } = useStockMovements();
  const actions = usePosActions();

  // Adjustment dialog
  const [adjTarget, setAdjTarget] = useState<CatalogItemView | null>(null);
  const [reasonCode, setReasonCode] = useState<StockAdjustmentReasonCode>('CORRECTION');
  const [countedQtyStr, setCountedQtyStr] = useState('');
  const [adjNote, setAdjNote] = useState('');
  const [saving, setSaving] = useState(false);

  const restrictedOffline = freshness ? !freshness.privilegedActionsAllowed : false;

  const filteredStock = catalog.filter((item) => {
    if (!item.trackStock) return false;
    if (!lowStockOnly) return true;
    return (
      item.displayedStockMilli <= 0 ||
      (item.lowStockThresholdMilli !== null &&
        item.displayedStockMilli <= item.lowStockThresholdMilli)
    );
  });

  const handleAdjust = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !adjTarget) return;
    const counted = Number(normalizeBurmeseDigits(countedQtyStr));
    if (!Number.isFinite(counted)) return;
    setSaving(true);
    try {
      await actions.adjustInventory({
        reasonCode,
        ...(adjNote.trim() ? { note: adjNote.trim() } : {}),
        items: [
          {
            variantId: adjTarget.variantId,
            expectedQuantityMilli: adjTarget.displayedStockMilli,
            countedQuantityMilli: Math.round(counted * 1000),
          },
        ],
        actorMemberId: member.memberId,
      });
      setAdjTarget(null);
      setAdjNote('');
      pushToast(t('inventory:adjustment.savedOffline'), 'success');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">{t('inventory:screen.title')}</h1>
          <p className="pos-text-caption">{t('inventory:screen.subtitle')}</p>
        </div>
      </div>

      {syncSnapshot.pendingCount > 0 ? (
        <Alert variant="info" title="Stocktake reminder">
          There are {syncSnapshot.pendingCount} unsynced operations on this device. Before a full
          stocktake across multiple counters, sync all devices first to avoid overlap conflicts.
        </Alert>
      ) : null}

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'levels' | 'movements')}
        items={[
          {
            id: 'levels',
            label: t('inventory:screen.stockLevels'),
            panel: (
              <div className="app-stack-md app-mt-md">
                <div className="app-row-gap">
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('inventory:screen.searchPlaceholder')}
                    leadingAddon={<Search size={18} />}
                    containerClassName="app-flex-1"
                  />
                  <label className="app-checkbox">
                    <input
                      type="checkbox"
                      checked={lowStockOnly}
                      onChange={(e) => setLowStockOnly(e.target.checked)}
                    />
                    <span>{t('inventory:screen.lowStockOnly')}</span>
                  </label>
                </div>

                <Card padding="none">
                  <Table
                    loading={loading}
                    rows={filteredStock}
                    getRowKey={(r) => r.variantId}
                    emptyState={
                      <EmptyState
                        title={t('inventory:screen.empty')}
                        description="Stock levels update automatically on every sale, return, receipt, or adjustment."
                      />
                    }
                    columns={[
                      {
                        key: 'item',
                        header: t('products:fields.name'),
                        render: (row) => (
                          <div>
                            <div className="pos-text-body-strong">{row.productName}</div>
                            <div className="pos-text-caption">{row.sku ?? row.variantName}</div>
                          </div>
                        ),
                      },
                      {
                        key: 'onHand',
                        header: t('inventory:levels.onHand'),
                        numeric: true,
                        render: (row) => (
                          <Badge
                            variant={
                              row.displayedStockMilli < 0
                                ? 'danger'
                                : row.displayedStockMilli === 0
                                  ? 'warning'
                                  : row.lowStockThresholdMilli !== null &&
                                      row.displayedStockMilli <= row.lowStockThresholdMilli
                                    ? 'warning'
                                    : 'success'
                            }
                          >
                            {formatQuantity(row.displayedStockMilli, locale)} {row.unitName}
                          </Badge>
                        ),
                      },
                      {
                        key: 'reorder',
                        header: t('inventory:levels.reorderPoint'),
                        numeric: true,
                        render: (row) =>
                          row.lowStockThresholdMilli !== null
                            ? `${formatQuantity(row.lowStockThresholdMilli, locale)} ${row.unitName}`
                            : '—',
                      },
                      {
                        key: 'actions',
                        header: t('common:table.actions'),
                        align: 'right',
                        render: (row) => (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={restrictedOffline}
                            leftIcon={<ClipboardList size={15} />}
                            onClick={() => {
                              setAdjTarget(row);
                              setReasonCode('CORRECTION');
                              setCountedQtyStr(String(row.displayedStockMilli / 1000));
                              setAdjNote('');
                            }}
                          >
                            {t('inventory:adjustment.newAdjustment')}
                          </Button>
                        ),
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
          {
            id: 'movements',
            label: t('inventory:screen.movements'),
            panel: (
              <Card padding="none" className="app-mt-md">
                <Table
                  rows={movements}
                  getRowKey={(m) => m.id}
                  emptyState={
                    <EmptyState
                      title="No stock movements yet"
                      description="Sales, returns, purchase receipts, and adjustments are logged here."
                    />
                  }
                  columns={[
                    {
                      key: 'date',
                      header: t('inventory:movement.date'),
                      render: (row) =>
                        formatDateTime(row.occurredAt, locale, workspace?.branchTimeZone),
                    },
                    {
                      key: 'item',
                      header: t('products:fields.name'),
                      render: (row) => row.productName,
                    },
                    {
                      key: 'type',
                      header: t('inventory:movement.type'),
                      render: (row) => (
                        <div className="app-row-gap">
                          <Badge variant="neutral">{t(`inventory:movementType.${row.type}`)}</Badge>
                          {row.unconfirmed ? <Badge variant="info">Local</Badge> : null}
                        </div>
                      ),
                    },
                    {
                      key: 'delta',
                      header: t('inventory:movement.quantity'),
                      numeric: true,
                      render: (row) => (
                        <span className="pos-text-body-strong tabular-nums">
                          {row.quantityDeltaMilli > 0 ? '+' : ''}
                          {formatQuantity(row.quantityDeltaMilli, locale)}
                        </span>
                      ),
                    },
                    {
                      key: 'note',
                      header: t('common:table.notes'),
                      render: (row) => row.note ?? '—',
                    },
                  ]}
                />
              </Card>
            ),
          },
        ]}
      />

      <Dialog
        open={adjTarget !== null}
        onClose={() => setAdjTarget(null)}
        title={`${t('inventory:adjustment.title')} · ${adjTarget?.productName ?? ''}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAdjTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="adj-form" variant="primary" loading={saving}>
              {t('inventory:adjustment.submit')}
            </Button>
          </>
        }
      >
        <form id="adj-form" className="app-stack-md" onSubmit={(e) => void handleAdjust(e)}>
          {reasonCode === 'STOCKTAKE' ? (
            <Alert variant="warning">{t('inventory:stocktake.overlapWarning')}</Alert>
          ) : null}
          <Select
            label={t('inventory:adjustment.reasonCode')}
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value as StockAdjustmentReasonCode)}
            options={[
              { value: 'STOCKTAKE', label: t('inventory:adjustmentReason.STOCKTAKE') },
              { value: 'CORRECTION', label: t('inventory:adjustmentReason.CORRECTION') },
              { value: 'DAMAGE', label: t('inventory:adjustmentReason.DAMAGE') },
              { value: 'EXPIRY', label: t('inventory:adjustmentReason.EXPIRY') },
              { value: 'OPENING', label: t('inventory:adjustmentReason.OPENING') },
            ]}
          />
          <div className="pos-text-caption">
            Expected on hand:{' '}
            <strong>
              {adjTarget ? formatQuantity(adjTarget.displayedStockMilli, locale) : 0}{' '}
              {adjTarget?.unitName}
            </strong>
          </div>
          <Input
            label={t('inventory:stocktake.countedQty')}
            inputMode="decimal"
            value={countedQtyStr}
            onChange={(e) => setCountedQtyStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Input
            label={t('inventory:adjustment.note')}
            value={adjNote}
            onChange={(e) => setAdjNote(e.target.value)}
          />
        </form>
      </Dialog>
    </div>
  );
}
