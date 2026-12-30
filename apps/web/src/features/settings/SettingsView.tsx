import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Select,
  Table,
  Tabs,
  normalizeBurmeseDigits,
} from '@pos/ui';
import { Download, RefreshCw, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  useLocalMembers,
  useLocalReferenceLists,
  useOutboxStatus,
  usePosActions,
  useT,
} from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';

export function SettingsView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const setLocale = usePosStore((s) => s.setLocale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const setBurmeseDigits = usePosStore((s) => s.setBurmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const syncSnapshot = usePosStore((s) => s.syncSnapshot);
  const pushToast = usePosStore((s) => s.pushToast);

  const { data: localMembers } = useLocalMembers();
  const { data: refs } = useLocalReferenceLists();
  const { data: outbox } = useOutboxStatus();
  const actions = usePosActions();

  const [tab, setTab] = useState('general');

  // Local settings form
  const [receiptHeader, setReceiptHeader] = useState(workspace?.receiptHeader ?? '');
  const [receiptFooter, setReceiptFooter] = useState(workspace?.receiptFooter ?? '');
  const [cashRoundingUnit, setCashRoundingUnit] = useState(
    String(workspace?.cashRoundingUnit ?? 0),
  );

  // Cloud admin session (for online-only admin tabs)
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [cloudAuthed, setCloudAuthed] = useState(Boolean(actions.cloudApi.getAccessToken()));
  const [cloudMsg, setCloudMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Online lists
  const [devices, setDevices] = useState<readonly Record<string, unknown>[]>([]);
  const [conflicts, setConflicts] = useState<readonly Record<string, unknown>[]>([]);
  const [quarantine, setQuarantine] = useState<readonly Record<string, unknown>[]>([]);
  const [subscription, setSubscription] = useState<Record<string, unknown> | null>(null);

  // Staff invite form
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');

  // Manual subscription payment form
  const [payPlanCode, setPayPlanCode] = useState('PRO');
  const [payMethod, setPayMethod] = useState<'KBZPAY' | 'WAVEPAY' | 'BANK_TRANSFER'>('KBZPAY');
  const [payAmount, setPayAmount] = useState('35000');
  const [payRef, setPayRef] = useState('');

  // Backup & Reset state
  const [backupPass, setBackupPass] = useState('');
  const [importPass, setImportPass] = useState('');
  const [exportedBackup, setExportedBackup] = useState(false);
  const [resetCountInput, setResetCountInput] = useState('');

  const pendingUnsynced =
    outbox.counts.PENDING +
    outbox.counts.IN_FLIGHT +
    outbox.counts.BLOCKED +
    outbox.counts.REJECTED;

  const handleSaveLocalSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!member) return;
    setBusy(true);
    try {
      await actions.updateLocalSetting({
        key: 'receipt.headerText',
        value: receiptHeader.trim(),
        scope: 'BRANCH',
        actorMemberId: member.memberId,
      });
      await actions.updateLocalSetting({
        key: 'receipt.footerText',
        value: receiptFooter.trim(),
        scope: 'BRANCH',
        actorMemberId: member.memberId,
      });
      await actions.updateLocalSetting({
        key: 'sales.cashRoundingUnit',
        value: Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(cashRoundingUnit)) || 0)),
        scope: 'ORGANIZATION',
        actorMemberId: member.memberId,
      });
      pushToast(t('settings:organization.saveSuccess'), 'success');
    } finally {
      setBusy(false);
    }
  };

  const handleCloudSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setCloudMsg(null);
    setBusy(true);
    try {
      await actions.loginUser({ email: adminEmail, password: adminPassword });
      setCloudAuthed(true);
      setAdminPassword('');
      pushToast('Signed in for online administration', 'success');
      await refreshCloudAdminData();
    } catch (err) {
      setCloudMsg(err instanceof Error ? err.message : 'Cloud sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const refreshCloudAdminData = async () => {
    setBusy(true);
    setCloudMsg(null);
    try {
      const [devList, confList, quarList, sub] = await Promise.all([
        actions.cloudApi.listDevices().catch(() => []),
        actions.cloudApi.listConflicts().catch(() => []),
        actions.cloudApi.listQuarantine().catch(() => []),
        actions.cloudApi.getSubscription().catch(() => null),
      ]);
      setDevices(devList);
      setConflicts(confList);
      setQuarantine(quarList);
      setSubscription(sub);
    } finally {
      setBusy(false);
    }
  };

  const handleInviteStaff = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace || !inviteEmail.trim() || !inviteName.trim()) return;
    setBusy(true);
    setCloudMsg(null);
    try {
      await actions.cloudApi.inviteStaff({
        name: inviteName.trim(),
        email: inviteEmail.trim(),
        roleId: inviteRoleId || 'CASHIER',
        branchIds: [workspace.branchId],
      });
      setInviteName('');
      setInviteEmail('');
      pushToast('Staff invitation sent', 'success');
    } catch (err) {
      setCloudMsg(err instanceof Error ? err.message : 'Failed to invite staff');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitSubPayment = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setCloudMsg(null);
    try {
      await actions.cloudApi.submitManualPayment({
        planCode: payPlanCode,
        method: payMethod,
        amount: Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(payAmount)) || 0)),
        reference: payRef.trim(),
      });
      setPayRef('');
      pushToast('Subscription payment submitted for review', 'success');
    } catch (err) {
      setCloudMsg(err instanceof Error ? err.message : 'Failed to submit payment');
    } finally {
      setBusy(false);
    }
  };

  const handleExportBackup = async () => {
    if (backupPass.length < 10) {
      pushToast('Passphrase must be at least 10 characters', 'warning');
      return;
    }
    setBusy(true);
    try {
      await actions.exportBackup(backupPass);
      setExportedBackup(true);
      setBackupPass('');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Backup export failed', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleImportBackup = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (importPass.length < 10) {
      pushToast('Enter passphrase (min 10 chars) first', 'warning');
      return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      await actions.importBackupFile(text, importPass);
      setImportPass('');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Recovery import failed', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleResetDevice = async () => {
    setBusy(true);
    try {
      await actions.resetDevice(Number(resetCountInput) || 0, exportedBackup);
      pushToast('Device reset complete', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Reset blocked', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const allConflicts = conflicts.length > 0 ? conflicts : refs.conflicts;

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">{t('settings:screen.title')}</h1>
          <p className="pos-text-caption">{t('settings:screen.subtitle')}</p>
        </div>
        {cloudAuthed ? (
          <Button
            size="sm"
            variant="secondary"
            loading={busy}
            leftIcon={<RefreshCw size={15} />}
            onClick={() => void refreshCloudAdminData()}
          >
            Refresh Cloud Data
          </Button>
        ) : null}
      </div>

      {cloudMsg ? <Alert variant="warning">{cloudMsg}</Alert> : null}

      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          {
            id: 'general',
            label: t('settings:screen.general'),
            panel: (
              <div className="app-grid-2 app-mt-md">
                <Card
                  title={t('settings:organization.title')}
                  subtitle={`${workspace?.organizationName ?? ''} · ${workspace?.branchName ?? ''}`}
                >
                  <form className="app-stack-md" onSubmit={(e) => void handleSaveLocalSettings(e)}>
                    <Select
                      label={t('settings:account.languagePreference')}
                      value={locale}
                      onChange={(e) => setLocale(e.target.value as 'en' | 'my')}
                      options={[
                        { value: 'en', label: 'English' },
                        { value: 'my', label: 'မြန်မာ (Burmese)' },
                      ]}
                    />
                    <label className="app-checkbox">
                      <input
                        type="checkbox"
                        checked={burmeseDigits}
                        onChange={(e) => setBurmeseDigits(e.target.checked)}
                      />
                      <span>{t('settings:account.burmeseDigits')}</span>
                    </label>
                    <Input
                      label={t('settings:receipts.headerText')}
                      value={receiptHeader}
                      onChange={(e) => setReceiptHeader(e.target.value)}
                    />
                    <Input
                      label={t('settings:receipts.footerText')}
                      value={receiptFooter}
                      onChange={(e) => setReceiptFooter(e.target.value)}
                    />
                    <Input
                      label="Cash rounding unit (MMK, e.g. 0 or 50 or 100)"
                      inputMode="decimal"
                      value={cashRoundingUnit}
                      onChange={(e) => setCashRoundingUnit(normalizeBurmeseDigits(e.target.value))}
                    />
                    <Button type="submit" variant="primary" loading={busy}>
                      {t('common:actions.save')}
                    </Button>
                  </form>
                </Card>

                <Card
                  title="Cloud Administration Session"
                  subtitle="Online-only actions (devices, staff invites, conflicts, quarantine, subscription) require an owner/manager web login."
                >
                  {cloudAuthed ? (
                    <div className="app-stack-md">
                      <Alert variant="success">Connected to online administration API.</Alert>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          void actions.cloudApi.logout().finally(() => setCloudAuthed(false));
                        }}
                      >
                        {t('common:actions.signOut')}
                      </Button>
                    </div>
                  ) : (
                    <form className="app-stack-md" onSubmit={(e) => void handleCloudSignIn(e)}>
                      <Input
                        label={t('settings:organization.email')}
                        type="email"
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        required
                      />
                      <Input
                        label="Password"
                        type="password"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        required
                      />
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={!syncSnapshot.isOnline}
                        loading={busy}
                      >
                        {syncSnapshot.isOnline ? 'Sign in for Cloud Admin' : 'Needs internet'}
                      </Button>
                    </form>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: 'taxUnits',
            label: `${t('settings:screen.taxRates')} & Units`,
            panel: (
              <div className="app-grid-2 app-mt-md">
                <Card title={t('settings:taxRates.title')} padding="none">
                  <Table
                    rows={refs.taxRates}
                    getRowKey={(r) => r.id}
                    emptyState={
                      <EmptyState
                        title="No tax rates"
                        description="Tax rates synced from the organization appear here."
                      />
                    }
                    columns={[
                      { key: 'name', header: t('settings:taxRates.name'), render: (r) => r.name },
                      {
                        key: 'rate',
                        header: t('settings:taxRates.ratePercent'),
                        numeric: true,
                        render: (r) => `${(r.rateBp / 100).toFixed(2)}%`,
                      },
                      {
                        key: 'inc',
                        header: 'Type',
                        render: (r) => (
                          <Badge variant="neutral">
                            {r.isInclusive ? 'Inclusive' : 'Exclusive'}
                          </Badge>
                        ),
                      },
                    ]}
                  />
                </Card>

                <Card title={t('products:units.title')} padding="none">
                  <Table
                    rows={refs.units}
                    getRowKey={(u) => u.id}
                    columns={[
                      { key: 'name', header: t('products:units.name'), render: (u) => u.name },
                      {
                        key: 'symbol',
                        header: t('products:units.symbol'),
                        render: (u) => u.symbol,
                      },
                      {
                        key: 'dec',
                        header: 'Decimal',
                        render: (u) => (u.allowDecimal ? 'Yes' : 'No'),
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
          {
            id: 'staff',
            label: t('settings:screen.staff'),
            panel: (
              <div className="app-grid-2 app-mt-md">
                <Card title={t('settings:staff.title')} padding="none">
                  <Table
                    rows={localMembers}
                    getRowKey={(m) => m.id}
                    columns={[
                      { key: 'name', header: t('settings:staff.name'), render: (m) => m.name },
                      {
                        key: 'role',
                        header: t('settings:staff.role'),
                        render: (m) => <Badge variant="info">{m.roleName}</Badge>,
                      },
                      {
                        key: 'limit',
                        header: 'Max Discount',
                        numeric: true,
                        render: (m) => `${m.discountLimitBp / 100}%`,
                      },
                      {
                        key: 'status',
                        header: t('common:table.status'),
                        render: (m) => (
                          <Badge variant={m.status === 'ACTIVE' ? 'success' : 'warning'}>
                            {m.status}
                          </Badge>
                        ),
                      },
                    ]}
                  />
                </Card>

                <Card title={t('settings:staff.inviteMember')}>
                  <form className="app-stack-md" onSubmit={(e) => void handleInviteStaff(e)}>
                    <Input
                      label={t('settings:staff.name')}
                      value={inviteName}
                      onChange={(e) => setInviteName(e.target.value)}
                      required
                    />
                    <Input
                      label={t('settings:staff.email')}
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      required
                    />
                    <Input
                      label="Role ID"
                      value={inviteRoleId}
                      onChange={(e) => setInviteRoleId(e.target.value)}
                      placeholder="Role UUID from cloud roles"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={!cloudAuthed || !syncSnapshot.isOnline}
                      loading={busy}
                    >
                      {cloudAuthed ? t('settings:staff.inviteMember') : 'Sign in online first'}
                    </Button>
                  </form>
                </Card>
              </div>
            ),
          },
          {
            id: 'devices',
            label: t('settings:screen.devices'),
            panel: (
              <Card
                className="app-mt-md"
                title={t('settings:devices.title')}
                subtitle={`Current device: ${workspace?.deviceCode ?? ''} (${workspace?.deviceId ?? ''})`}
                padding="none"
              >
                <Table
                  rows={devices}
                  getRowKey={(d, i) => String(d.id ?? i)}
                  emptyState={
                    <EmptyState
                      title="No cloud device list loaded"
                      description="Sign in to Cloud Administration to inspect, revoke, or restore devices."
                    />
                  }
                  columns={[
                    {
                      key: 'name',
                      header: t('settings:devices.deviceName'),
                      render: (d) => (
                        <div>
                          <div className="pos-text-body-strong">
                            {String(d.name ?? d.code ?? '')}
                          </div>
                          <div className="pos-text-caption">{String(d.deviceCode ?? '')}</div>
                        </div>
                      ),
                    },
                    {
                      key: 'status',
                      header: t('common:table.status'),
                      render: (d) => (
                        <Badge variant={d.status === 'ACTIVE' ? 'success' : 'danger'}>
                          {String(d.status ?? 'ACTIVE')}
                        </Badge>
                      ),
                    },
                    {
                      key: 'actions',
                      header: t('common:table.actions'),
                      align: 'right',
                      render: (d) => {
                        const devId = String(d.id ?? '');
                        return (
                          <div className="app-row-gap app-justify-end">
                            {d.status === 'ACTIVE' ? (
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => {
                                  void actions.cloudApi
                                    .revokeDevice(devId, 'Revoked from POS settings')
                                    .then(() => refreshCloudAdminData());
                                }}
                              >
                                {t('settings:devices.revoke')}
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  void actions.cloudApi
                                    .restoreDevice(devId)
                                    .then(() => refreshCloudAdminData());
                                }}
                              >
                                {t('settings:devices.restore')}
                              </Button>
                            )}
                          </div>
                        );
                      },
                    },
                  ]}
                />
              </Card>
            ),
          },
          {
            id: 'conflicts',
            label: `${t('sync:conflicts.title')} & Quarantine`,
            panel: (
              <div className="app-stack-md app-mt-md">
                <Card title={t('sync:conflicts.title')} padding="none">
                  <Table
                    rows={allConflicts}
                    getRowKey={(c, i) => String(c.id ?? i)}
                    emptyState={
                      <EmptyState
                        title={t('sync:conflicts.empty')}
                        description="Any offline stock, credit, discount, or field conflicts appear here for review."
                      />
                    }
                    columns={[
                      {
                        key: 'type',
                        header: 'Conflict',
                        render: (c) => (
                          <div>
                            <div className="pos-text-body-strong">
                              {String(c.type ?? 'CONFLICT')}
                            </div>
                            <div className="pos-text-caption">
                              {String(c.entityType ?? '')} · {String(c.entityId ?? '')}
                            </div>
                          </div>
                        ),
                      },
                      {
                        key: 'status',
                        header: t('common:table.status'),
                        render: (c) => (
                          <Badge variant={c.status === 'OPEN' ? 'warning' : 'success'}>
                            {String(c.status ?? 'OPEN')}
                          </Badge>
                        ),
                      },
                      {
                        key: 'actions',
                        header: t('common:table.actions'),
                        align: 'right',
                        render: (c) =>
                          c.status === 'OPEN' && cloudAuthed ? (
                            <div className="app-row-gap app-justify-end">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  void actions.cloudApi
                                    .resolveConflict(String(c.id), 'KEEP_SERVER')
                                    .then(() => refreshCloudAdminData());
                                }}
                              >
                                {t('sync:conflicts.keepServer')}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  void actions.cloudApi
                                    .resolveConflict(String(c.id), 'DISMISSED')
                                    .then(() => refreshCloudAdminData());
                                }}
                              >
                                {t('sync:conflicts.dismiss')}
                              </Button>
                            </div>
                          ) : null,
                      },
                    ]}
                  />
                </Card>

                <Card title={t('sync:quarantine.title')} padding="none">
                  <Table
                    rows={quarantine}
                    getRowKey={(q, i) => String(q.id ?? i)}
                    emptyState={
                      <EmptyState
                        title={t('sync:quarantine.empty')}
                        description={t('sync:quarantine.subtitle')}
                      />
                    }
                    columns={[
                      {
                        key: 'op',
                        header: 'Operation',
                        render: (q) => (
                          <div>
                            <div className="pos-text-body-strong">{String(q.type ?? '')}</div>
                            <div className="pos-text-caption">
                              Device: {String(q.deviceId ?? '')}
                            </div>
                          </div>
                        ),
                      },
                      {
                        key: 'decision',
                        header: t('sync:quarantine.decision'),
                        render: (q) => (
                          <Badge variant="warning">{String(q.decision ?? 'PENDING')}</Badge>
                        ),
                      },
                      {
                        key: 'actions',
                        header: t('common:table.actions'),
                        align: 'right',
                        render: (q) =>
                          q.decision === 'PENDING' && cloudAuthed ? (
                            <div className="app-row-gap app-justify-end">
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                  void actions.cloudApi
                                    .decideQuarantine(String(q.id), 'APPLIED')
                                    .then(() => refreshCloudAdminData());
                                }}
                              >
                                {t('sync:quarantine.applyOperation')}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => {
                                  void actions.cloudApi
                                    .decideQuarantine(
                                      String(q.id),
                                      'DISCARDED',
                                      'Discarded by owner',
                                    )
                                    .then(() => refreshCloudAdminData());
                                }}
                              >
                                {t('sync:quarantine.discardOperation')}
                              </Button>
                            </div>
                          ) : null,
                      },
                    ]}
                  />
                </Card>
              </div>
            ),
          },
          {
            id: 'subscription',
            label: t('settings:screen.subscription'),
            panel: (
              <div className="app-grid-2 app-mt-md">
                <Card title={t('settings:subscription.title')}>
                  {subscription ? (
                    <pre className="receipt-preview-pre">
                      {JSON.stringify(subscription, null, 2)}
                    </pre>
                  ) : (
                    <p className="pos-text-caption">{t('settings:subscription.offlineNotice')}</p>
                  )}
                </Card>

                <Card title={t('settings:subscription.submitPayment')}>
                  <form className="app-stack-md" onSubmit={(e) => void handleSubmitSubPayment(e)}>
                    <Select
                      label="Plan"
                      value={payPlanCode}
                      onChange={(e) => setPayPlanCode(e.target.value)}
                      options={[
                        { value: 'STARTER', label: 'Starter' },
                        { value: 'PRO', label: 'Pro' },
                        { value: 'BUSINESS', label: 'Business' },
                      ]}
                    />
                    <Select
                      label={t('pos:payment.method')}
                      value={payMethod}
                      onChange={(e) =>
                        setPayMethod(e.target.value as 'KBZPAY' | 'WAVEPAY' | 'BANK_TRANSFER')
                      }
                      options={[
                        { value: 'KBZPAY', label: 'KBZPay' },
                        { value: 'WAVEPAY', label: 'WavePay' },
                        { value: 'BANK_TRANSFER', label: 'Bank Transfer' },
                      ]}
                    />
                    <Input
                      label="Amount (MMK)"
                      inputMode="decimal"
                      value={payAmount}
                      onChange={(e) => setPayAmount(normalizeBurmeseDigits(e.target.value))}
                      required
                    />
                    <Input
                      label={t('settings:subscription.paymentReference')}
                      value={payRef}
                      onChange={(e) => setPayRef(e.target.value)}
                      required
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={!cloudAuthed || !syncSnapshot.isOnline}
                      loading={busy}
                    >
                      {t('settings:subscription.submitPayment')}
                    </Button>
                  </form>
                </Card>
              </div>
            ),
          },
          {
            id: 'backup',
            label: t('sync:backup.title'),
            panel: (
              <div className="app-grid-2 app-mt-md">
                <Card title={t('sync:backup.title')}>
                  <div className="app-stack-md">
                    <Input
                      label={t('sync:backup.passphrase')}
                      type="password"
                      value={backupPass}
                      onChange={(e) => setBackupPass(e.target.value)}
                      hint="AES-256-GCM + PBKDF2-SHA-256 · minimum 10 characters"
                    />
                    <Button
                      variant="primary"
                      loading={busy}
                      leftIcon={<Download size={16} />}
                      onClick={() => void handleExportBackup()}
                    >
                      {t('sync:backup.exportBackup')}
                    </Button>

                    <div className="app-divider-top app-pt-sm app-stack-sm">
                      <Input
                        label="Import / Recovery Passphrase"
                        type="password"
                        value={importPass}
                        onChange={(e) => setImportPass(e.target.value)}
                      />
                      <label className="pos-btn pos-btn--secondary pos-btn--md pos-btn--full">
                        <Upload size={16} />
                        <span>{t('sync:backup.importBackup')}</span>
                        <input
                          type="file"
                          accept="application/json,.json"
                          className="pos-sr-only"
                          onChange={(e) => void handleImportBackup(e)}
                        />
                      </label>
                    </div>
                  </div>
                </Card>

                <Card title="Reset Device" actions={<ShieldAlert size={18} />}>
                  <div className="app-stack-md">
                    <Alert variant="warning">
                      Resetting clears this device&apos;s local database. Unsynced operations (
                      {pendingUnsynced}) cannot be reset until you export an encrypted backup and
                      type the exact pending count.
                    </Alert>
                    {pendingUnsynced > 0 ? (
                      <Input
                        label={`Type "${pendingUnsynced}" after exporting backup to confirm`}
                        value={resetCountInput}
                        onChange={(e) => setResetCountInput(e.target.value)}
                      />
                    ) : null}
                    <Button
                      variant="danger"
                      loading={busy}
                      leftIcon={<Trash2 size={16} />}
                      disabled={
                        pendingUnsynced > 0 &&
                        (!exportedBackup || Number(resetCountInput) !== pendingUnsynced)
                      }
                      onClick={() => void handleResetDevice()}
                    >
                      Reset Device Data
                    </Button>
                  </div>
                </Card>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
