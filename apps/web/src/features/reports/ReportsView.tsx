import { formatDateTime, formatQuantity } from '@pos/i18n';
import { Alert, Badge, Button, Card, EmptyState, Input, MoneyText, Table, Tabs } from '@pos/ui';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useLocalReports, usePosActions, useT } from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';

export function ReportsView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const syncSnapshot = usePosStore((s) => s.syncSnapshot);
  const activeCashSession = usePosStore((s) => s.activeCashSession);
  const setActiveRoute = usePosStore((s) => s.setActiveRoute);
  const actions = usePosActions();

  const today = actions.todayBusinessDate();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [tab, setTab] = useState<'local' | 'cloud' | 'audit'>('local');

  const { data: report, loading } = useLocalReports(fromDate, toDate);

  const [cloudSales, setCloudSales] = useState<Record<string, unknown> | null>(null);
  const [auditLogs, setAuditLogs] = useState<readonly Record<string, unknown>[]>([]);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const loadCloudSales = async () => {
    setCloudError(null);
    setLoadingCloud(true);
    try {
      const data = await actions.cloudApi.getSalesReport(fromDate, toDate);
      setCloudSales(data);
    } catch (err) {
      setCloudError(
        err instanceof Error
          ? err.message
          : 'Online sign-in and internet connection required for cloud reports.',
      );
    } finally {
      setLoadingCloud(false);
    }
  };

  const loadAuditLogs = async () => {
    setCloudError(null);
    setLoadingCloud(true);
    try {
      const logs = await actions.cloudApi.listAuditLogs(50);
      setAuditLogs(logs);
    } catch (err) {
      setCloudError(
        err instanceof Error
          ? err.message
          : 'Online sign-in and internet connection required for audit logs.',
      );
    } finally {
      setLoadingCloud(false);
    }
  };

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">
            {t('reports:dashboard.title')} & {t('reports:screen.title')}
          </h1>
          <p className="pos-text-caption">
            {t('reports:dashboard.welcome', { name: member?.name ?? 'Owner' })} ·{' '}
            {workspace?.branchName}
          </p>
        </div>
        <div className="app-row-gap">
          <Input
            type="date"
            aria-label="From date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
          <Input
            type="date"
            aria-label="To date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
          />
        </div>
      </div>

      {/* KPI Dashboard Cards */}
      <div className="kpi-grid">
        <Card title={t('reports:sales.netSales')}>
          <MoneyText
            amount={report?.netSales ?? 0}
            size="total"
            locale={locale}
            currencyCode={workspace?.currencyCode}
            burmeseDigits={burmeseDigits}
          />
          <div className="pos-text-caption">
            {report?.totalSalesCount ?? 0} receipts · Discounts:{' '}
            <MoneyText
              amount={report?.totalDiscounts ?? 0}
              locale={locale}
              currencyCode={workspace?.currencyCode}
              burmeseDigits={burmeseDigits}
            />
          </div>
        </Card>

        <Card title={t('reports:dashboard.cashInDrawer')}>
          <MoneyText
            amount={activeCashSession?.expectedAmount ?? 0}
            size="total"
            locale={locale}
            currencyCode={workspace?.currencyCode}
            burmeseDigits={burmeseDigits}
          />
          <div className="pos-text-caption">
            {activeCashSession ? 'Drawer open' : 'No open cash session'}
          </div>
        </Card>

        <Card title={t('reports:dashboard.receivables')}>
          <MoneyText
            amount={report?.customerReceivablesTotal ?? 0}
            size="total"
            locale={locale}
            currencyCode={workspace?.currencyCode}
            burmeseDigits={burmeseDigits}
          />
          <div className="pos-text-caption">
            Payables:{' '}
            <MoneyText
              amount={report?.supplierPayablesTotal ?? 0}
              locale={locale}
              currencyCode={workspace?.currencyCode}
              burmeseDigits={burmeseDigits}
            />
          </div>
        </Card>

        <Card title={t('reports:dashboard.pendingSync')}>
          <div className="pos-text-total tabular-nums">{syncSnapshot.pendingCount}</div>
          <div className="app-row-gap">
            <Badge variant={syncSnapshot.openConflictCount > 0 ? 'warning' : 'neutral'}>
              {syncSnapshot.openConflictCount} conflicts
            </Badge>
            <Button size="sm" variant="ghost" onClick={() => setActiveRoute('pos')}>
              Open POS
            </Button>
          </div>
        </Card>
      </div>

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'local' | 'cloud' | 'audit')}
        items={[
          {
            id: 'local',
            label: 'Local Offline Reports',
            panel: (
              <div className="app-stack-md app-mt-md">
                {report ? (
                  <Alert variant="info">
                    {t('reports:screen.offlineDataNotice')} As of{' '}
                    <strong>
                      {formatDateTime(report.asOf, locale, workspace?.branchTimeZone)}
                    </strong>
                    .
                  </Alert>
                ) : null}

                <div className="app-grid-2">
                  <Card title={t('reports:sales.byPaymentMethod')} padding="none">
                    <Table
                      loading={loading}
                      rows={report?.byPaymentMethod ?? []}
                      getRowKey={(r) => r.method}
                      emptyState={
                        <EmptyState
                          title="No sales in this range"
                          description="Complete sales on POS to see payment breakdowns."
                        />
                      }
                      columns={[
                        {
                          key: 'method',
                          header: t('pos:payment.method'),
                          render: (row) => t(`common:paymentMethod.${row.method}`),
                        },
                        {
                          key: 'count',
                          header: 'Count',
                          numeric: true,
                          render: (row) => row.count,
                        },
                        {
                          key: 'unverified',
                          header: 'Unverified',
                          numeric: true,
                          render: (row) =>
                            row.unverifiedTotal > 0 ? (
                              <Badge variant="warning">
                                <MoneyText
                                  amount={row.unverifiedTotal}
                                  locale={locale}
                                  currencyCode={workspace?.currencyCode}
                                />
                              </Badge>
                            ) : (
                              '0'
                            ),
                        },
                        {
                          key: 'total',
                          header: t('pos:cart.total'),
                          numeric: true,
                          render: (row) => (
                            <MoneyText
                              amount={row.total}
                              locale={locale}
                              currencyCode={workspace?.currencyCode}
                              burmeseDigits={burmeseDigits}
                              className="pos-text-body-strong"
                            />
                          ),
                        },
                      ]}
                    />
                  </Card>

                  <Card title={t('reports:inventory.lowStockItems')} padding="none">
                    <Table
                      loading={loading}
                      rows={report?.lowStockItems ?? []}
                      getRowKey={(r) => r.variantId}
                      emptyState={
                        <EmptyState
                          title="All stock levels healthy"
                          description="Items below their reorder threshold will appear here."
                        />
                      }
                      columns={[
                        {
                          key: 'name',
                          header: t('products:fields.name'),
                          render: (row) => row.productName,
                        },
                        {
                          key: 'stock',
                          header: t('inventory:levels.onHand'),
                          numeric: true,
                          render: (row) => (
                            <Badge variant={row.displayedStockMilli <= 0 ? 'danger' : 'warning'}>
                              {formatQuantity(row.displayedStockMilli, locale)}
                            </Badge>
                          ),
                        },
                        {
                          key: 'threshold',
                          header: 'Reorder',
                          numeric: true,
                          render: (row) => formatQuantity(row.thresholdMilli, locale),
                        },
                      ]}
                    />
                  </Card>
                </div>

                <Card title={t('reports:parties.topCustomers')} padding="none">
                  <Table
                    loading={loading}
                    rows={report?.topCustomers ?? []}
                    getRowKey={(c) => c.id}
                    emptyState={
                      <EmptyState
                        title="No customers"
                        description="Customer balances appear here."
                      />
                    }
                    columns={[
                      {
                        key: 'name',
                        header: t('parties:fields.name'),
                        render: (row) => row.name,
                      },
                      {
                        key: 'phone',
                        header: t('parties:fields.phone'),
                        render: (row) => row.phone ?? '—',
                      },
                      {
                        key: 'balance',
                        header: t('parties:customers.balance'),
                        numeric: true,
                        render: (row) => (
                          <MoneyText
                            amount={row.displayedBalance}
                            locale={locale}
                            currencyCode={workspace?.currencyCode}
                            burmeseDigits={burmeseDigits}
                          />
                        ),
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
          {
            id: 'cloud',
            label: 'Cloud Reports (Online)',
            panel: (
              <Card
                className="app-mt-md"
                title={t('reports:screen.serverDataNotice')}
                actions={
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!syncSnapshot.isOnline}
                    loading={loadingCloud}
                    leftIcon={<RefreshCw size={15} />}
                    onClick={() => void loadCloudSales()}
                  >
                    Fetch Cloud Report
                  </Button>
                }
              >
                <div className="app-stack-md">
                  {!syncSnapshot.isOnline ? (
                    <Alert variant="info">
                      Needs internet connection to load consolidated multi-branch reports.
                    </Alert>
                  ) : null}
                  {cloudError ? <Alert variant="warning">{cloudError}</Alert> : null}
                  {cloudSales ? (
                    <pre className="receipt-preview-pre">{JSON.stringify(cloudSales, null, 2)}</pre>
                  ) : (
                    <p className="pos-text-caption">
                      Sign in as an owner/manager in Settings → Cloud Session to query consolidated
                      server reports across all branches.
                    </p>
                  )}
                </div>
              </Card>
            ),
          },
          {
            id: 'audit',
            label: 'Audit Log (Online)',
            panel: (
              <Card
                className="app-mt-md"
                title="Organization Audit Log"
                actions={
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!syncSnapshot.isOnline}
                    loading={loadingCloud}
                    leftIcon={<RefreshCw size={15} />}
                    onClick={() => void loadAuditLogs()}
                  >
                    Load Audit Logs
                  </Button>
                }
              >
                <div className="app-stack-md">
                  {cloudError ? <Alert variant="warning">{cloudError}</Alert> : null}
                  {auditLogs.length === 0 ? (
                    <EmptyState
                      title="No cloud audit logs loaded"
                      description="Connect online with an owner session and click Load Audit Logs."
                    />
                  ) : (
                    <div className="outbox-list">
                      {auditLogs.map((log, i) => (
                        <div key={String(log.id ?? i)} className="outbox-row">
                          <div>
                            <div className="pos-text-body-strong">
                              {String(log.action ?? log.event ?? 'EVENT')}
                            </div>
                            <div className="pos-text-caption">
                              {String(log.occurredAt ?? log.createdAt ?? '')}
                            </div>
                          </div>
                          <Badge variant="neutral">{String(log.entityType ?? 'SYSTEM')}</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            ),
          },
        ]}
      />
    </div>
  );
}
