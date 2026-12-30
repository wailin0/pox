import { formatDate, normalizeSearchText, type Locale } from '@pos/i18n';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Input,
  Table,
  type BadgeVariant,
  type TableColumn,
} from '@pos/ui';
import { Building2, RefreshCw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { PlatformOrganization, SubscriptionStatus } from '../api/client';
import { adminText, sharedText } from '../i18n/adminStrings';

export interface OrganizationsScreenProps {
  locale: Locale;
  organizations: readonly PlatformOrganization[];
  loading?: boolean | undefined;
  error?: string | null | undefined;
  onRefresh: () => void;
  initialSearchQuery?: string | undefined;
}

function subscriptionBadgeVariant(status: SubscriptionStatus): BadgeVariant {
  switch (status) {
    case 'ACTIVE':
      return 'success';
    case 'TRIALING':
      return 'info';
    case 'GRACE':
      return 'warning';
    case 'EXPIRED':
      return 'danger';
    case 'CANCELLED':
    default:
      return 'neutral';
  }
}

export function OrganizationsScreen({
  locale,
  organizations,
  loading = false,
  error = null,
  onRefresh,
  initialSearchQuery = '',
}: OrganizationsScreenProps) {
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);

  const filteredOrganizations = useMemo(() => {
    const query = normalizeSearchText(searchQuery);
    if (!query) {
      return organizations;
    }
    return organizations.filter((org) => {
      const haystack = normalizeSearchText(
        `${org.name} ${org.planCode} ${org.subscriptionStatus} ${org.currencyCode} ${org.id}`,
      );
      return haystack.includes(query);
    });
  }, [organizations, searchQuery]);

  const columns: readonly TableColumn<PlatformOrganization>[] = [
    {
      key: 'name',
      header: adminText(locale, 'organizations.colName'),
      render: (row) => (
        <div className="admin-cell-stack">
          <span className="admin-cell-primary">{row.name}</span>
          <span className="admin-subtext admin-mono">{row.id.slice(0, 8)}</span>
        </div>
      ),
    },
    {
      key: 'planCode',
      header: adminText(locale, 'organizations.colPlan'),
      render: (row) => (
        <Badge variant={row.planCode.toUpperCase() === 'FREE' ? 'neutral' : 'info'}>
          {row.planCode}
        </Badge>
      ),
    },
    {
      key: 'subscriptionStatus',
      header: adminText(locale, 'organizations.colSubscriptionStatus'),
      render: (row) => (
        <Badge variant={subscriptionBadgeVariant(row.subscriptionStatus)}>
          {sharedText(locale, `settings:subscription.status.${row.subscriptionStatus}`)}
        </Badge>
      ),
    },
    {
      key: 'periodEnd',
      header: adminText(locale, 'organizations.colPeriodEnd'),
      render: (row) => (
        <span className="tabular-nums">
          {row.periodEnd
            ? formatDate(row.periodEnd, locale)
            : adminText(locale, 'organizations.noPeriodEnd')}
        </span>
      ),
    },
    {
      key: 'currencyCode',
      header: adminText(locale, 'organizations.colCurrency'),
      render: (row) => <span className="admin-mono">{row.currencyCode}</span>,
    },
    {
      key: 'createdAt',
      header: adminText(locale, 'organizations.colCreatedAt'),
      render: (row) => <span className="tabular-nums">{formatDate(row.createdAt, locale)}</span>,
    },
  ];

  return (
    <section className="admin-section" aria-labelledby="admin-organizations-heading">
      <div className="admin-page-header">
        <div>
          <h2 id="admin-organizations-heading" className="admin-page-title">
            {adminText(locale, 'organizations.title')}
          </h2>
          <p className="admin-page-subtitle">{adminText(locale, 'organizations.subtitle')}</p>
        </div>

        <div className="admin-toolbar-right">
          <span className="admin-count">
            {adminText(locale, 'organizations.countSummary', {
              shown: filteredOrganizations.length,
              total: organizations.length,
            })}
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

      <div className="admin-toolbar">
        <div className="admin-search-wrap">
          <Input
            type="search"
            aria-label={adminText(locale, 'organizations.searchLabel')}
            placeholder={adminText(locale, 'organizations.searchPlaceholder')}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            leadingAddon={<Search size={18} />}
          />
        </div>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      <Table
        columns={columns}
        rows={filteredOrganizations}
        getRowKey={(row) => row.id}
        loading={loading}
        caption={adminText(locale, 'organizations.tableCaption')}
        emptyState={
          <EmptyState
            icon={<Building2 size={32} />}
            title={adminText(locale, 'organizations.emptyTitle')}
            description={adminText(locale, 'organizations.emptyDescription')}
          />
        }
      />
    </section>
  );
}
