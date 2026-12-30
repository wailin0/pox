import { Alert, Badge, Button, Card, NumericKeypad } from '@pos/ui';
import { Globe, Lock, UserCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocalMembers, usePosActions, useT } from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';

export function PinLockView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const toggleLocale = usePosStore((s) => s.toggleLocale);
  const workspace = usePosStore((s) => s.workspace);
  const freshness = usePosStore((s) => s.freshness);
  const { data: members } = useLocalMembers();
  const actions = usePosActions();

  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockSeconds, setLockSeconds] = useState(0);
  const [verifying, setVerifying] = useState(false);

  const activeMembers = members.filter((m) => m.status === 'ACTIVE');
  const currentMemberId = selectedMemberId || activeMembers[0]?.id || '';
  const currentMember = activeMembers.find((m) => m.id === currentMemberId);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockSeconds((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockSeconds]);

  const submitPin = async (enteredPin: string) => {
    if (!currentMemberId || verifying || lockSeconds > 0) return;
    setVerifying(true);
    setError(null);
    try {
      const res = await actions.verifyPin(currentMemberId, enteredPin);
      if (!res.ok) {
        if (res.errorCode === 'LOCKED') {
          const secs = Math.max(1, Math.ceil((res.remainingLockMs ?? 30_000) / 1000));
          setLockSeconds(secs);
          setError(`Too many incorrect attempts. Locked for ${secs}s.`);
        } else if (res.errorCode === 'MEMBER_INACTIVE') {
          setError('This staff account is suspended or inactive.');
        } else {
          setError(`Incorrect PIN (${res.failedAttempts ?? 1}/5 failed attempts).`);
        }
        setPin('');
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleDigit = (digit: string) => {
    if (lockSeconds > 0 || verifying) return;
    setError(null);
    const next = (pin + digit).slice(0, 6);
    setPin(next);
    if (next.length === 6) {
      void submitPin(next);
    }
  };

  return (
    <div className="auth-page">
      <div className="pin-container">
        <div className="auth-header">
          <div>
            <h1 className="pos-text-heading">{workspace?.organizationName ?? 'POS'}</h1>
            <p className="pos-text-caption">
              {workspace?.branchName} · {workspace?.deviceCode}
            </p>
          </div>
          <Button variant="ghost" size="sm" leftIcon={<Globe size={16} />} onClick={toggleLocale}>
            {locale === 'en' ? 'မြန်မာ' : 'EN'}
          </Button>
        </div>

        {freshness?.clockRolledBack ? (
          <Alert variant="warning" title="Clock rollback detected">
            System clock is more than 24 hours behind the last recorded time. Please check device
            date/time.
          </Alert>
        ) : null}

        {freshness && freshness.level !== 'OK' ? (
          <Alert variant="warning">
            Offline for {freshness.daysSinceLastSync} days. Selling remains available; connect to
            sync soon.
          </Alert>
        ) : null}

        {workspace?.isDemoMode ? (
          <Alert variant="info" title="Demo PINs">
            Owner (U Kyaw Min): <strong>123456</strong> · Cashier (Ma Su Hlaing):{' '}
            <strong>111111</strong>
          </Alert>
        ) : null}

        <Card
          title={t('settings:account.verifyPin')}
          subtitle={currentMember ? `${currentMember.name} · ${currentMember.roleName}` : undefined}
          actions={<Lock size={18} />}
        >
          <div className="app-stack-md">
            <div className="staff-picker" role="radiogroup" aria-label="Select staff member">
              {activeMembers.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={m.id === currentMemberId}
                  className={`staff-chip ${m.id === currentMemberId ? 'staff-chip--active' : ''}`}
                  onClick={() => {
                    setSelectedMemberId(m.id);
                    setPin('');
                    setError(null);
                    setLockSeconds(0);
                  }}
                >
                  <UserCheck size={16} />
                  <span>{m.name}</span>
                  <Badge variant="neutral">{m.roleName}</Badge>
                </button>
              ))}
            </div>

            {lockSeconds > 0 ? (
              <Alert variant="danger" title="PIN entry temporarily locked">
                Please wait {lockSeconds} seconds before trying again.
              </Alert>
            ) : error ? (
              <Alert variant="danger">{error}</Alert>
            ) : null}

            <div className="pin-dots" aria-label={`Entered ${pin.length} of 6 digits`}>
              {Array.from({ length: 6 }, (_, idx) => (
                <span
                  key={idx}
                  className={`pin-dot ${idx < pin.length ? 'pin-dot--filled' : ''}`}
                />
              ))}
            </div>

            <NumericKeypad
              disabled={lockSeconds > 0 || verifying}
              onDigit={handleDigit}
              onBackspace={() => setPin((p) => p.slice(0, -1))}
              onClear={() => setPin('')}
            />

            <Button
              variant="primary"
              fullWidth
              disabled={pin.length < 4 || lockSeconds > 0}
              loading={verifying}
              onClick={() => void submitPin(pin)}
            >
              Unlock Register
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
