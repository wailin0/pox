import { Skeleton, ToastStack } from '@pos/ui';
import { AppShell } from './components/AppShell';
import { OnboardingView } from './features/auth/OnboardingView';
import { PinLockView } from './features/auth/PinLockView';
import { CatalogView } from './features/catalog/CatalogView';
import { FinanceView } from './features/finance/FinanceView';
import { InventoryView } from './features/inventory/InventoryView';
import { PartiesView } from './features/parties/PartiesView';
import { PosView } from './features/pos/PosView';
import { SalesHistoryView } from './features/pos/SalesHistoryView';
import { ReportsView } from './features/reports/ReportsView';
import { SettingsView } from './features/settings/SettingsView';
import { usePosBootstrapInit } from './hooks/usePosApp';
import { usePosStore } from './hooks/usePosStore';

export function App() {
  const { ready } = usePosBootstrapInit();
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const activeRoute = usePosStore((s) => s.activeRoute);
  const toasts = usePosStore((s) => s.toasts);
  const dismissToast = usePosStore((s) => s.dismissToast);

  if (!ready) {
    return (
      <div className="auth-page">
        <div className="pin-container">
          <Skeleton variant="rect" height={48} />
          <Skeleton variant="rect" height={180} />
        </div>
      </div>
    );
  }

  let content;
  if (!workspace) {
    content = <OnboardingView />;
  } else if (!member) {
    content = <PinLockView />;
  } else {
    let view;
    switch (activeRoute) {
      case 'pos':
        view = <PosView />;
        break;
      case 'sales':
        view = <SalesHistoryView />;
        break;
      case 'catalog':
        view = <CatalogView />;
        break;
      case 'inventory':
        view = <InventoryView />;
        break;
      case 'parties':
        view = <PartiesView />;
        break;
      case 'finance':
        view = <FinanceView />;
        break;
      case 'reports':
        view = <ReportsView />;
        break;
      case 'settings':
        view = <SettingsView />;
        break;
    }
    content = <AppShell>{view}</AppShell>;
  }

  return (
    <>
      {content}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
