import { clsx } from 'clsx';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ReactNode } from 'react';

export type SyncIndicatorState =
  | 'access_removed'
  | 'auth_required'
  | 'sync_failed'
  | 'conflict_detected'
  | 'offline'
  | 'syncing'
  | 'pending'
  | 'synced'
  | 'online';

export type SyncTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface SyncIndicatorProps {
  state: SyncIndicatorState;
  label: string;
  pendingCount?: number | undefined;
  onClick?: (() => void) | undefined;
  ariaLabel?: string | undefined;
  className?: string | undefined;
}

function getTone(state: SyncIndicatorState): SyncTone {
  switch (state) {
    case 'access_removed':
    case 'sync_failed':
      return 'danger';
    case 'auth_required':
    case 'conflict_detected':
      return 'warning';
    case 'synced':
      return 'success';
    case 'syncing':
    case 'pending':
      return 'info';
    case 'offline':
    case 'online':
      return 'neutral';
  }
}

function getIcon(state: SyncIndicatorState): ReactNode {
  switch (state) {
    case 'access_removed':
      return <ShieldAlert size={16} aria-hidden="true" />;
    case 'auth_required':
      return <KeyRound size={16} aria-hidden="true" />;
    case 'sync_failed':
      return <AlertCircle size={16} aria-hidden="true" />;
    case 'conflict_detected':
      return <AlertTriangle size={16} aria-hidden="true" />;
    case 'offline':
      return <WifiOff size={16} aria-hidden="true" />;
    case 'syncing':
      return <RefreshCw size={16} className="pos-spin" aria-hidden="true" />;
    case 'pending':
      return <CloudUpload size={16} aria-hidden="true" />;
    case 'synced':
      return <CheckCircle2 size={16} aria-hidden="true" />;
    case 'online':
      return <Wifi size={16} aria-hidden="true" />;
  }
}

export function SyncIndicator({
  state,
  label,
  pendingCount,
  onClick,
  ariaLabel,
  className,
}: SyncIndicatorProps) {
  const tone = getTone(state);
  const showCount = typeof pendingCount === 'number' && pendingCount > 0;
  const classes = clsx('pos-sync', `pos-sync--${tone}`, className);

  const content = (
    <>
      {getIcon(state)}
      <span>{label}</span>
      {showCount ? <span className="pos-sync-count">{pendingCount}</span> : null}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel ?? label}
        data-sync-state={state}
        data-pending-count={pendingCount ?? 0}
        className={classes}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={ariaLabel}
      data-sync-state={state}
      data-pending-count={pendingCount ?? 0}
      className={classes}
    >
      {content}
    </span>
  );
}
