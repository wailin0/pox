import { formatDateTime } from '@pos/i18n';
import { Alert, Badge, Button, Drawer, Input, type BadgeVariant } from '@pos/ui';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { useState, type ChangeEvent } from 'react';
import { useOutboxStatus, usePosActions, useT } from '../hooks/usePosApp';
import { usePosStore } from '../hooks/usePosStore';
import type { AppOutboxStatus } from '../types/pos';

function outboxBadgeVariant(status: AppOutboxStatus): BadgeVariant {
  switch (status) {
    case 'ACKED':
      return 'success';
    case 'PENDING':
    case 'IN_FLIGHT':
      return 'info';
    case 'BLOCKED':
    case 'QUARANTINED':
      return 'warning';
    case 'REJECTED':
      return 'danger';
  }
}

export function SyncDrawer() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const open = usePosStore((s) => s.syncDrawerOpen);
  const setOpen = usePosStore((s) => s.setSyncDrawerOpen);
  const syncSnapshot = usePosStore((s) => s.syncSnapshot);
  const workspace = usePosStore((s) => s.workspace);
  const pushToast = usePosStore((s) => s.pushToast);

  const { data: outbox, reload } = useOutboxStatus();
  const actions = usePosActions();

  const [syncing, setSyncing] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [backupError, setBackupError] = useState<string | null>(null);
  const [busyBackup, setBusyBackup] = useState(false);

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      await actions.syncNow();
      await reload();
      pushToast(t('sync:state.SYNCED'), 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Sync failed', 'danger');
    } finally {
      setSyncing(false);
    }
  };

  const handleExport = async () => {
    setBackupError(null);
    if (exportPassphrase.length < 10) {
      setBackupError('Passphrase must be at least 10 characters.');
      return;
    }
    setBusyBackup(true);
    try {
      await actions.exportBackup(exportPassphrase);
      setExportPassphrase('');
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusyBackup(false);
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupError(null);
    if (importPassphrase.length < 10) {
      setBackupError('Enter the backup passphrase (min 10 chars) before selecting a file.');
      return;
    }
    setBusyBackup(true);
    try {
      const text = await file.text();
      await actions.importBackupFile(text, importPassphrase);
      setImportPassphrase('');
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Failed to decrypt backup');
    } finally {
      setBusyBackup(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={() => setOpen(false)}
      title={t('sync:center.title')}
      description={
        syncSnapshot.lastSyncedAt
          ? t('sync:center.lastSynced', {
              time: formatDateTime(syncSnapshot.lastSyncedAt, locale, workspace?.branchTimeZone),
            })
          : t('sync:center.neverSynced')
      }
      width="md"
    >
      <div className="app-stack-md">
        {syncSnapshot.lastErrorMessage ? (
          <Alert variant="danger" title={syncSnapshot.lastErrorCode ?? 'Sync error'}>
            {syncSnapshot.lastErrorMessage}
          </Alert>
        ) : null}

        <div className="sync-counts-grid">
          <div className="sync-count-box">
            <span className="pos-text-caption">PENDING</span>
            <strong className="pos-text-title tabular-nums">{outbox.counts.PENDING}</strong>
          </div>
          <div className="sync-count-box">
            <span className="pos-text-caption">IN_FLIGHT</span>
            <strong className="pos-text-title tabular-nums">{outbox.counts.IN_FLIGHT}</strong>
          </div>
          <div className="sync-count-box">
            <span className="pos-text-caption">BLOCKED</span>
            <strong className="pos-text-title tabular-nums">{outbox.counts.BLOCKED}</strong>
          </div>
          <div className="sync-count-box">
            <span className="pos-text-caption">REJECTED</span>
            <strong className="pos-text-title tabular-nums">{outbox.counts.REJECTED}</strong>
          </div>
          <div className="sync-count-box">
            <span className="pos-text-caption">QUARANTINED</span>
            <strong className="pos-text-title tabular-nums">{outbox.counts.QUARANTINED}</strong>
          </div>
          <div className="sync-count-box">
            <span className="pos-text-caption">ACKED</span>
            <strong className="pos-text-title tabular-nums">{outbox.counts.ACKED}</strong>
          </div>
        </div>

        <Button
          variant="primary"
          fullWidth
          loading={syncing || syncSnapshot.isSyncing}
          leftIcon={<RefreshCw size={18} />}
          onClick={() => void handleSyncNow()}
        >
          {t('sync:center.syncNow')}
        </Button>

        <section className="app-stack-sm">
          <h3 className="pos-text-body-strong">{t('sync:outbox.title')}</h3>
          {outbox.rows.length === 0 ? (
            <p className="pos-text-caption">{t('sync:outbox.empty')}</p>
          ) : (
            <div className="outbox-list">
              {outbox.rows.slice(0, 30).map((op) => (
                <div key={op.opId} className="outbox-row">
                  <div>
                    <div className="pos-text-body-strong">
                      #{op.deviceSeq} · {op.type}
                    </div>
                    <div className="pos-text-caption">
                      {formatDateTime(op.occurredAt, locale, workspace?.branchTimeZone)} ·{' '}
                      {t('sync:outbox.attempts')}: {op.attemptCount}
                    </div>
                    {op.lastError ? (
                      <div className="pos-text-caption app-text-danger">{op.lastError}</div>
                    ) : null}
                  </div>
                  <Badge variant={outboxBadgeVariant(op.status)}>
                    {t(`sync:outboxStatus.${op.status}`)}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="app-stack-sm app-divider-top">
          <h3 className="pos-text-body-strong">{t('sync:backup.title')}</h3>
          {backupError ? <Alert variant="danger">{backupError}</Alert> : null}

          <Input
            label={t('sync:backup.passphrase')}
            type="password"
            value={exportPassphrase}
            onChange={(e) => setExportPassphrase(e.target.value)}
            placeholder="At least 10 characters"
          />
          <Button
            variant="secondary"
            fullWidth
            loading={busyBackup}
            leftIcon={<Download size={16} />}
            onClick={() => void handleExport()}
          >
            {t('sync:backup.exportBackup')}
          </Button>

          <Input
            label={t('sync:backup.importBackup')}
            type="password"
            value={importPassphrase}
            onChange={(e) => setImportPassphrase(e.target.value)}
            placeholder="Enter passphrase to decrypt backup file"
          />
          <label className="pos-btn pos-btn--secondary pos-btn--md pos-btn--full">
            <Upload size={16} />
            <span>{t('sync:backup.importBackup')}</span>
            <input
              type="file"
              accept="application/json,.json"
              className="pos-sr-only"
              onChange={(e) => void handleImportFile(e)}
            />
          </label>
        </section>
      </div>
    </Drawer>
  );
}
