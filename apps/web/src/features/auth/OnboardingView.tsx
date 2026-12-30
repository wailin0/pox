import { Alert, Badge, Button, Card, Input, Select, Tabs } from '@pos/ui';
import { CheckCircle2, Globe, Loader2, Play, Store } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { usePosActions, useT, type AuthUserSession } from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { BootstrapProgressView } from '../../types/pos';

export function OnboardingView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const toggleLocale = usePosStore((s) => s.toggleLocale);
  const actions = usePosActions();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [session, setSession] = useState<AuthUserSession | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [deviceName, setDeviceName] = useState('Front Counter 1');
  const [replacesDeviceId, setReplacesDeviceId] = useState('');
  const [bootstrap, setBootstrap] = useState<BootstrapProgressView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Login form state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register form state
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regOrgName, setRegOrgName] = useState('');
  const [regBranchName, setRegBranchName] = useState('Main Branch');
  const [regBranchCode, setRegBranchCode] = useState('MAIN');
  const [regPin, setRegPin] = useState('123456');

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const auth = await actions.loginUser({ email: loginEmail, password: loginPassword });
      setSession(auth);
      setSelectedBranchId(auth.branches[0]?.id ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const auth = await actions.registerOrganization({
        name: regName,
        email: regEmail,
        password: regPassword,
        organizationName: regOrgName,
        branchName: regBranchName,
        branchCode: regBranchCode,
        pin: regPin,
      });
      setSession(auth);
      setSelectedBranchId(auth.branches[0]?.id ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register organization');
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterDevice = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    const branch = session.branches.find((b) => b.id === selectedBranchId) ?? session.branches[0];
    if (!branch) {
      setError('Select a branch for this device.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await actions.registerDeviceAndBootstrap(
        {
          organizationId: session.organization.id,
          organizationName: session.organization.name,
          branchId: branch.id,
          branchName: branch.name,
          branchCode: branch.code,
          deviceName: deviceName.trim() || 'POS Counter',
          ...(replacesDeviceId.trim() ? { replacesDeviceId: replacesDeviceId.trim() } : {}),
        },
        (progress) => setBootstrap(progress),
      );
    } catch (err) {
      setBootstrap({
        state: 'FAILED',
        currentStep: t('sync:bootstrap.failedMessage'),
        percent: 0,
        totalRecords: 0,
        downloadedRecords: 0,
        errorMessage: err instanceof Error ? err.message : 'Bootstrap failed',
      });
      setError(err instanceof Error ? err.message : 'Device registration failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDemoLaunch = async () => {
    setError(null);
    setBusy(true);
    try {
      await actions.launchDemoShop();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start demo workspace');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-container">
        <div className="auth-header">
          <div className="app-row-gap">
            <Store size={28} />
            <div>
              <h1 className="pos-text-heading">{t('common:app.name')}</h1>
              <p className="pos-text-caption">{t('common:app.tagline')}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" leftIcon={<Globe size={16} />} onClick={toggleLocale}>
            {locale === 'en' ? 'မြန်မာ' : 'EN'}
          </Button>
        </div>

        {/* Quick Offline Demo Launcher */}
        <Card
          title="Try Offline Demo Shop"
          subtitle="Explore POS selling, Burmese/Zawgyi search, receipts, returns, inventory & local reports immediately — no server needed."
          actions={<Badge variant="info">MMK · Offline Ready</Badge>}
        >
          <div className="app-row-between">
            <div className="pos-text-caption">
              Includes Shwe Mingalar Mart catalog · Owner PIN: <strong>123456</strong> · Cashier
              PIN: <strong>111111</strong>
            </div>
            <Button
              variant="pay"
              loading={busy && !session}
              leftIcon={<Play size={16} />}
              onClick={() => void handleDemoLaunch()}
            >
              Launch Demo Shop
            </Button>
          </div>
        </Card>

        {error ? <Alert variant="danger">{error}</Alert> : null}

        {bootstrap ? (
          <Card title={t('sync:bootstrap.title')} subtitle={bootstrap.currentStep}>
            <div className="app-stack-md">
              <div
                className="progress-track"
                role="progressbar"
                aria-valuenow={bootstrap.percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="progress-fill" style={{ width: `${bootstrap.percent}%` }} />
              </div>
              <div className="app-row-between">
                <span className="pos-text-body-strong tabular-nums">{bootstrap.percent}%</span>
                <span className="pos-text-caption">
                  {bootstrap.state === 'READY' ? (
                    <span className="app-row-gap">
                      <CheckCircle2 size={16} /> {t('sync:bootstrap.readyMessage')}
                    </span>
                  ) : bootstrap.state === 'FAILED' ? (
                    bootstrap.errorMessage
                  ) : (
                    <span className="app-row-gap">
                      <Loader2 size={16} className="pos-spin" />
                      {bootstrap.downloadedRecords > 0
                        ? `${bootstrap.downloadedRecords} / ${bootstrap.totalRecords} records`
                        : bootstrap.currentStep}
                    </span>
                  )}
                </span>
              </div>
              {bootstrap.state === 'FAILED' ? (
                <Button variant="primary" onClick={() => setBootstrap(null)}>
                  {t('sync:bootstrap.retryBootstrap')}
                </Button>
              ) : null}
            </div>
          </Card>
        ) : session ? (
          <Card
            title={t('settings:devices.registerDevice')}
            subtitle={`${session.organization.name} · Signed in as ${session.user.name}`}
          >
            <form className="app-stack-md" onSubmit={(e) => void handleRegisterDevice(e)}>
              <Select
                label={t('settings:devices.branch')}
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                required
                options={session.branches.map((b) => ({
                  value: b.id,
                  label: `${b.name} (${b.code})`,
                }))}
              />
              <Input
                label={t('settings:devices.deviceName')}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                required
              />
              <Input
                label="Replace existing device ID (optional)"
                value={replacesDeviceId}
                onChange={(e) => setReplacesDeviceId(e.target.value)}
                hint="Leave blank for a new counter; enter an existing device ID to replace a lost or broken device."
              />
              <div className="app-row-between">
                <Button variant="secondary" onClick={() => setSession(null)}>
                  {t('common:actions.back')}
                </Button>
                <Button type="submit" variant="primary" loading={busy}>
                  Register & Download Data
                </Button>
              </div>
            </form>
          </Card>
        ) : (
          <Card padding="md">
            <Tabs
              value={mode}
              onChange={(v) => {
                setMode(v as 'login' | 'register');
                setError(null);
              }}
              items={[
                {
                  id: 'login',
                  label: t('settings:account.signIn'),
                  panel: (
                    <form className="app-stack-md app-mt-md" onSubmit={(e) => void handleLogin(e)}>
                      <Input
                        label={t('settings:organization.email')}
                        type="email"
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        required
                      />
                      <Input
                        label="Password"
                        type="password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        required
                      />
                      <Button type="submit" variant="primary" fullWidth loading={busy}>
                        {t('settings:account.signIn')}
                      </Button>
                    </form>
                  ),
                },
                {
                  id: 'register',
                  label: t('settings:account.register'),
                  panel: (
                    <form
                      className="app-stack-md app-mt-md"
                      onSubmit={(e) => void handleRegister(e)}
                    >
                      <div className="app-grid-2">
                        <Input
                          label={t('settings:staff.name')}
                          value={regName}
                          onChange={(e) => setRegName(e.target.value)}
                          required
                        />
                        <Input
                          label={t('settings:organization.email')}
                          type="email"
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          required
                        />
                        <Input
                          label="Password"
                          type="password"
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          required
                        />
                        <Input
                          label={t('settings:staff.pinSetup')}
                          value={regPin}
                          onChange={(e) => setRegPin(e.target.value)}
                          hint="6-digit POS unlock PIN"
                          required
                        />
                        <Input
                          label={t('settings:organization.name')}
                          value={regOrgName}
                          onChange={(e) => setRegOrgName(e.target.value)}
                          required
                        />
                        <Input
                          label={t('settings:branches.name')}
                          value={regBranchName}
                          onChange={(e) => setRegBranchName(e.target.value)}
                          required
                        />
                        <Input
                          label={t('settings:branches.code')}
                          value={regBranchCode}
                          onChange={(e) => setRegBranchCode(e.target.value)}
                          required
                        />
                      </div>
                      <Button type="submit" variant="primary" fullWidth loading={busy}>
                        {t('settings:account.register')}
                      </Button>
                    </form>
                  ),
                },
              ]}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
