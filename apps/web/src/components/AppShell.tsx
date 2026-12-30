import { hasPermission } from '@pos/domain';
import { Alert, Badge, Button, SyncIndicator, type SyncIndicatorState } from '@pos/ui';
import {
  BarChart3,
  Boxes,
  Globe,
  Lock,
  Package,
  Receipt,
  Settings,
  ShoppingCart,
  Users,
  Wallet,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { usePosActions, useT } from '../hooks/usePosApp';
import { usePosStore } from '../hooks/usePosStore';
import type { AppRoute, AppSyncStatus } from '../types/pos';
import { SyncDrawer } from './SyncDrawer';

function mapSyncIndicatorState(status: AppSyncStatus): SyncIndicatorState {
  switch (status) {
    case 'ACCESS_REMOVED':
      return 'access_removed';
    case 'AUTH_REQUIRED':
      return 'auth_required';
    case 'SYNC_FAILED':
      return 'sync_failed';
    case 'CONFLICT_DETECTED':
      return 'conflict_detected';
    case 'OFFLINE':
      return 'offline';
    case 'SYNCING':
      return 'syncing';
    case 'PENDING_CHANGES':
      return 'pending';
    case 'SYNCED':
      return 'synced';
    case 'ONLINE':
      return 'online';
  }
}

interface NavItem {
  readonly id: AppRoute;
  readonly labelKey: string;
  readonly icon: ReactNode;
  readonly phoneBar?: boolean;
  readonly visible: boolean;
}

export interface AppShellProps {
  readonly children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const toggleLocale = usePosStore((s) => s.toggleLocale);
  const activeRoute = usePosStore((s) => s.activeRoute);
  const setActiveRoute = usePosStore((s) => s.setActiveRoute);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const syncSnapshot = usePosStore((s) => s.syncSnapshot);
  const freshness = usePosStore((s) => s.freshness);
  const setSyncDrawerOpen = usePosStore((s) => s.setSyncDrawerOpen);
  const activeCashSession = usePosStore((s) => s.activeCashSession);
  const actions = usePosActions();

  const perms = member?.permissions ?? [];
  const allNavItems: NavItem[] = [
    {
      id: 'pos',
      labelKey: 'common:nav.pos',
      icon: <ShoppingCart size={20} />,
      phoneBar: true,
      visible: hasPermission(perms, 'sale.create'),
    },
    {
      id: 'sales',
      labelKey: 'common:nav.sales',
      icon: <Receipt size={20} />,
      phoneBar: true,
      visible: hasPermission(perms, 'sale.create') || hasPermission(perms, 'sale.return'),
    },
    {
      id: 'catalog',
      labelKey: 'common:nav.products',
      icon: <Package size={20} />,
      phoneBar: true,
      visible: hasPermission(perms, 'product.manage') || hasPermission(perms, 'sale.create'),
    },
    {
      id: 'inventory',
      labelKey: 'common:nav.inventory',
      icon: <Boxes size={20} />,
      visible: hasPermission(perms, 'inventory.adjust') || hasPermission(perms, 'product.manage'),
    },
    {
      id: 'parties',
      labelKey: 'common:nav.customers',
      icon: <Users size={20} />,
      visible: hasPermission(perms, 'customer.manage') || hasPermission(perms, 'supplier.manage'),
    },
    {
      id: 'finance',
      labelKey: 'common:nav.cashDrawer',
      icon: <Wallet size={20} />,
      visible:
        hasPermission(perms, 'cash.session') ||
        hasPermission(perms, 'purchase.manage') ||
        hasPermission(perms, 'expense.manage'),
    },
    {
      id: 'reports',
      labelKey: 'common:nav.reports',
      icon: <BarChart3 size={20} />,
      visible: hasPermission(perms, 'report.view'),
    },
    {
      id: 'settings',
      labelKey: 'common:nav.settings',
      icon: <Settings size={20} />,
      phoneBar: true,
      visible: true,
    },
  ];
  const navItems = allNavItems.filter((item) => item.visible);

  // Full-screen Access Removed notice (OFFLINE_ARCHITECTURE §6, UI_UX §9)
  if (syncSnapshot.accessRemoved) {
    return (
      <div className="app-access-removed">
        <div className="app-access-removed-card">
          <Alert variant="danger" title={t('sync:banner.accessRemoved')}>
            {t('sync:banner.accessRemovedDetail')}
          </Alert>
          <p className="pos-text-body">
            {t('sync:center.pendingCount', { count: syncSnapshot.pendingCount })}
          </p>
          <div className="app-row-gap">
            <Button variant="primary" onClick={() => setSyncDrawerOpen(true)}>
              {t('sync:backup.exportBackup')}
            </Button>
            <Button variant="secondary" onClick={() => void actions.syncNow()}>
              {t('sync:quarantine.uploadPending')}
            </Button>
          </div>
        </div>
        <SyncDrawer />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-topbar">
        <div className="app-topbar-left">
          <span className="app-brand">{workspace?.organizationName ?? t('common:app.name')}</span>
          {workspace ? (
            <Badge variant="neutral">
              {workspace.branchName} · {workspace.deviceCode}
            </Badge>
          ) : null}
          {workspace?.isDemoMode ? <Badge variant="info">Demo Mode</Badge> : null}
          {activeCashSession ? (
            <Badge variant="success">{t('pos:shift.activeSession')}</Badge>
          ) : null}
        </div>

        <div className="app-topbar-right">
          <SyncIndicator
            state={mapSyncIndicatorState(syncSnapshot.status)}
            label={t(`sync:state.${syncSnapshot.status}`)}
            pendingCount={syncSnapshot.pendingCount}
            onClick={() => setSyncDrawerOpen(true)}
          />

          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Globe size={16} />}
            onClick={toggleLocale}
            aria-label={t('common:language.label')}
          >
            {locale === 'en' ? 'မြန်မာ' : 'EN'}
          </Button>

          {member ? (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Lock size={15} />}
              onClick={actions.lockScreen}
              title={t('settings:account.switchCashier')}
            >
              {member.name}
            </Button>
          ) : null}
        </div>
      </header>

      {/* Persistent status banners (never modal-interrupt selling) */}
      <div className="app-banners">
        {!syncSnapshot.isOnline ? (
          <Alert variant="info">{t('sync:banner.offlineMode')}</Alert>
        ) : null}
        {freshness?.clockRolledBack ? (
          <Alert variant="warning" title="Device clock appears behind">
            Your device clock moved backwards by more than 24 hours. An audit record has been
            queued. Please verify the system date and time.
          </Alert>
        ) : null}
        {freshness?.level === 'WARN' ? (
          <Alert variant="warning" title="Device has not synced recently">
            Last sync was {freshness.daysSinceLastSync} days ago. Connect to the internet to back up
            your sales. Selling continues normally.
          </Alert>
        ) : null}
        {freshness?.level === 'RESTRICT_PRIVILEGED' ? (
          <Alert variant="warning" title="Privileged actions paused offline">
            Over 30 days since last sync. Selling, receiving payments, and closing cash still work,
            but refunds, price edits, and stock adjustments require syncing.
          </Alert>
        ) : null}
        {freshness?.entitlementExpired ? (
          <Alert variant="warning" title="Subscription offline grace expired">
            Selling continues normally, but adding new premium features is paused until you connect
            and renew.
          </Alert>
        ) : null}
        {freshness && freshness.storageWarnLevel !== 'OK' ? (
          <Alert
            variant={freshness.storageWarnLevel === 'URGENT' ? 'danger' : 'warning'}
            title={`Storage ${freshness.storageUsagePercent}% full`}
          >
            Sync and export a backup soon so sales are never blocked by browser storage limits.
          </Alert>
        ) : null}
      </div>

      <div className="app-body">
        <nav className="app-rail" aria-label="Main navigation">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`app-rail-item ${activeRoute === item.id ? 'app-rail-item--active' : ''}`}
              aria-current={activeRoute === item.id ? 'page' : undefined}
              onClick={() => setActiveRoute(item.id)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </button>
          ))}
        </nav>

        <main className="app-main">{children}</main>
      </div>

      <nav className="app-bottom-bar" aria-label="Mobile navigation">
        {navItems
          .filter((i) => i.phoneBar)
          .map((item) => (
            <button
              key={item.id}
              type="button"
              className={`app-bottom-item ${activeRoute === item.id ? 'app-bottom-item--active' : ''}`}
              aria-current={activeRoute === item.id ? 'page' : undefined}
              onClick={() => setActiveRoute(item.id)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </button>
          ))}
      </nav>

      <SyncDrawer />
    </div>
  );
}
