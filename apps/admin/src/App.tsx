import type { Locale } from '@pos/i18n';
import { Badge, Button, ToastStack, type ToastItem } from '@pos/ui';
import { Building2, CreditCard, LogOut, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdminApiClient,
  AdminApiError,
  type PaymentStatusFilter,
  type PlatformLoginInput,
  type PlatformOrganization,
  type PlatformPayment,
} from './api/client';
import { adminText, sharedText, translateApiError } from './i18n/adminStrings';
import { LoginScreen } from './screens/LoginScreen';
import { OrganizationsScreen } from './screens/OrganizationsScreen';
import { PaymentsQueueScreen } from './screens/PaymentsQueueScreen';

type AdminTab = 'payments' | 'organizations';

export interface AppProps {
  apiClient?: AdminApiClient | undefined;
  initialLocale?: Locale | undefined;
}

export function App({ apiClient, initialLocale = 'en' }: AppProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [authenticated, setAuthenticated] = useState<boolean>(
    () => apiClient?.isAuthenticated() ?? false,
  );
  const [sessionExpired, setSessionExpired] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('payments');

  const [paymentFilter, setPaymentFilter] = useState<PaymentStatusFilter>('PENDING_REVIEW');
  const [payments, setPayments] = useState<PlatformPayment[]>([]);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  const [organizations, setOrganizations] = useState<PlatformOrganization[]>([]);
  const [orgsLoading, setOrgsLoading] = useState(false);
  const [orgsError, setOrgsError] = useState<string | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const handleUnauthorized = useCallback(() => {
    setAuthenticated(false);
    setSessionExpired(true);
    setPayments([]);
    setOrganizations([]);
  }, []);

  const clientRef = useRef<AdminApiClient | null>(null);
  if (clientRef.current === null) {
    clientRef.current =
      apiClient ??
      new AdminApiClient({
        baseUrl: '/v1',
        onUnauthorized: handleUnauthorized,
      });
  }

  const pushToast = useCallback((message: string, variant: ToastItem['variant'] = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev, { id, message, variant }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const loadPayments = useCallback(
    async (status: PaymentStatusFilter) => {
      const client = clientRef.current;
      if (!client || !client.isAuthenticated()) return;
      setPaymentsLoading(true);
      setPaymentsError(null);
      try {
        const res = await client.listPayments({ status, limit: 100 });
        setPayments(res.items);
      } catch (err) {
        if (err instanceof AdminApiError) {
          setPaymentsError(translateApiError(locale, err.code));
        } else {
          setPaymentsError(translateApiError(locale, 'UNKNOWN_ERROR'));
        }
      } finally {
        setPaymentsLoading(false);
      }
    },
    [locale],
  );

  const loadOrganizations = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !client.isAuthenticated()) return;
    setOrgsLoading(true);
    setOrgsError(null);
    try {
      const res = await client.listOrganizations({ limit: 100 });
      setOrganizations(res.items);
    } catch (err) {
      if (err instanceof AdminApiError) {
        setOrgsError(translateApiError(locale, err.code));
      } else {
        setOrgsError(translateApiError(locale, 'UNKNOWN_ERROR'));
      }
    } finally {
      setOrgsLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    if (!authenticated) return;
    if (activeTab === 'payments') {
      void loadPayments(paymentFilter);
    } else {
      void loadOrganizations();
    }
  }, [authenticated, activeTab, paymentFilter, loadPayments, loadOrganizations]);

  const handleLogin = async (input: PlatformLoginInput) => {
    const client = clientRef.current;
    if (!client) return;
    await client.login(input);
    setSessionExpired(false);
    setAuthenticated(true);
  };

  const handleSignOut = () => {
    clientRef.current?.clearToken();
    setAuthenticated(false);
    setSessionExpired(false);
    setPayments([]);
    setOrganizations([]);
    setPaymentsError(null);
    setOrgsError(null);
  };

  const handleApprovePayment = async (paymentId: string) => {
    const client = clientRef.current;
    if (!client) return;
    await client.approvePayment(paymentId);
    pushToast(adminText(locale, 'payments.approveSuccess'), 'success');
    await loadPayments(paymentFilter);
  };

  const handleRejectPayment = async (paymentId: string, reason: string) => {
    const client = clientRef.current;
    if (!client) return;
    await client.rejectPayment(paymentId, reason);
    pushToast(adminText(locale, 'payments.rejectSuccess'), 'info');
    await loadPayments(paymentFilter);
  };

  if (!authenticated) {
    return (
      <LoginScreen
        locale={locale}
        onLocaleChange={setLocale}
        onLogin={handleLogin}
        sessionExpired={sessionExpired}
      />
    );
  }

  const pendingCount = payments.filter((item) => item.status === 'PENDING_REVIEW').length;

  return (
    <div className="admin-shell" lang={locale}>
      <header className="admin-header">
        <div className="admin-header-inner">
          <div className="admin-brand">
            <span className="admin-brand-icon" aria-hidden="true">
              <ShieldCheck size={20} />
            </span>
            <div className="admin-brand-text">
              <h1 className="admin-brand-title">{sharedText(locale, 'settings:admin.title')}</h1>
              <p className="admin-brand-subtitle">{adminText(locale, 'brandSubtitle')}</p>
            </div>
          </div>

          <nav className="admin-nav" aria-label={adminText(locale, 'navAriaLabel')}>
            <button
              type="button"
              className={`admin-nav-btn${activeTab === 'payments' ? ' admin-nav-btn--active' : ''}`}
              aria-current={activeTab === 'payments' ? 'page' : undefined}
              onClick={() => setActiveTab('payments')}
            >
              <CreditCard size={18} aria-hidden="true" />
              <span>{sharedText(locale, 'settings:admin.paymentReviews')}</span>
              {paymentFilter === 'PENDING_REVIEW' && pendingCount > 0 ? (
                <Badge variant="warning">{pendingCount}</Badge>
              ) : null}
            </button>

            <button
              type="button"
              className={`admin-nav-btn${activeTab === 'organizations' ? ' admin-nav-btn--active' : ''}`}
              aria-current={activeTab === 'organizations' ? 'page' : undefined}
              onClick={() => setActiveTab('organizations')}
            >
              <Building2 size={18} aria-hidden="true" />
              <span>{sharedText(locale, 'settings:admin.tenants')}</span>
            </button>
          </nav>

          <div className="admin-header-actions">
            <div
              className="admin-lang-toggle"
              role="group"
              aria-label={adminText(locale, 'languageSwitcherLabel')}
            >
              <button
                type="button"
                className={`admin-lang-btn${locale === 'en' ? ' admin-lang-btn--active' : ''}`}
                aria-pressed={locale === 'en'}
                onClick={() => setLocale('en')}
              >
                {sharedText(locale, 'common:language.en')}
              </button>
              <button
                type="button"
                className={`admin-lang-btn${locale === 'my' ? ' admin-lang-btn--active' : ''}`}
                aria-pressed={locale === 'my'}
                onClick={() => setLocale('my')}
              >
                {sharedText(locale, 'common:language.my')}
              </button>
            </div>

            <Button
              variant="secondary"
              size="sm"
              leftIcon={<LogOut size={16} />}
              onClick={handleSignOut}
            >
              {sharedText(locale, 'common:actions.signOut')}
            </Button>
          </div>
        </div>
      </header>

      <main className="admin-main">
        {activeTab === 'payments' ? (
          <PaymentsQueueScreen
            locale={locale}
            payments={payments}
            statusFilter={paymentFilter}
            onStatusFilterChange={setPaymentFilter}
            loading={paymentsLoading}
            error={paymentsError}
            onRefresh={() => {
              void loadPayments(paymentFilter);
            }}
            onApprove={handleApprovePayment}
            onReject={handleRejectPayment}
          />
        ) : (
          <OrganizationsScreen
            locale={locale}
            organizations={organizations}
            loading={orgsLoading}
            error={orgsError}
            onRefresh={() => {
              void loadOrganizations();
            }}
          />
        )}
      </main>

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        dismissLabel={sharedText(locale, 'common:actions.close')}
      />
    </div>
  );
}
