import { hasPermission, type PermissionCode } from '@pos/domain';
import { Alert, Button, Dialog, NumericKeypad, Select } from '@pos/ui';
import { useState } from 'react';
import { useLocalMembers, usePosActions } from '../hooks/usePosApp';

export interface SupervisorPinModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly actionDescription: string;
  readonly requiredPermission?: PermissionCode;
  readonly requiredDiscountLimitBp?: number;
  readonly onApproved: (approverMemberId: string, approverName: string) => void;
}

export function SupervisorPinModal({
  open,
  onClose,
  actionDescription,
  requiredPermission,
  requiredDiscountLimitBp,
  onApproved,
}: SupervisorPinModalProps) {
  const { data: members } = useLocalMembers();
  const actions = usePosActions();

  const eligibleSupervisors = members.filter((m) => {
    if (m.status !== 'ACTIVE') return false;
    if (requiredPermission && !hasPermission(m.permissions, requiredPermission)) return false;
    if (requiredDiscountLimitBp !== undefined && m.discountLimitBp < requiredDiscountLimitBp) {
      return false;
    }
    return true;
  });

  const [selectedId, setSelectedId] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const effectiveId = selectedId || eligibleSupervisors[0]?.id || '';

  const handleDigit = (d: string) => {
    setError(null);
    setPin((prev) => (prev + d).slice(0, 6));
  };

  const handleSubmit = async () => {
    if (!effectiveId) {
      setError('No eligible supervisor available on this device.');
      return;
    }
    if (pin.length < 4) {
      setError('Enter supervisor PIN');
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      const res = await actions.verifySupervisorPin(effectiveId, pin);
      if (!res.ok || !res.member) {
        setError(
          res.errorCode === 'LOCKED'
            ? `PIN locked. Try again in ${Math.ceil((res.remainingLockMs ?? 0) / 1000)}s.`
            : 'Invalid supervisor PIN.',
        );
        setPin('');
        return;
      }
      setPin('');
      onApproved(res.member.memberId, res.member.name);
      onClose();
    } finally {
      setVerifying(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Supervisor Approval Required"
      description={actionDescription}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={verifying} onClick={() => void handleSubmit()}>
            Approve
          </Button>
        </>
      }
    >
      <div className="app-stack-md">
        {error ? <Alert variant="danger">{error}</Alert> : null}

        <Select
          label="Supervisor"
          value={effectiveId}
          onChange={(e) => setSelectedId(e.target.value)}
          options={eligibleSupervisors.map((m) => ({
            value: m.id,
            label: `${m.name} (${m.roleName})`,
          }))}
        />

        <div className="pin-dots" aria-label={`Entered ${pin.length} of 6 digits`}>
          {Array.from({ length: 6 }, (_, idx) => (
            <span key={idx} className={`pin-dot ${idx < pin.length ? 'pin-dot--filled' : ''}`} />
          ))}
        </div>

        <NumericKeypad
          onDigit={handleDigit}
          onBackspace={() => setPin((p) => p.slice(0, -1))}
          onClear={() => setPin('')}
        />
      </div>
    </Dialog>
  );
}
