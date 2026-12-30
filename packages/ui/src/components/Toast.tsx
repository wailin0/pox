import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

export type ToastVariant = 'neutral' | 'success' | 'info' | 'warning' | 'danger';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  message: ReactNode;
  variant?: ToastVariant | undefined;
  durationMs?: number | undefined;
  action?: ToastAction | undefined;
}

export interface ToastStackProps {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
  defaultDurationMs?: number | undefined;
  dismissLabel?: string | undefined;
  ariaLabel?: string | undefined;
  className?: string | undefined;
}

interface ToastRowProps {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  defaultDurationMs: number;
  dismissLabel: string;
}

function ToastRow({ toast, onDismiss, defaultDurationMs, dismissLabel }: ToastRowProps) {
  const duration = toast.durationMs ?? defaultDurationMs;
  const variant = toast.variant ?? 'neutral';

  useEffect(() => {
    if (duration <= 0) return;
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, duration);
    return () => {
      window.clearTimeout(timer);
    };
  }, [toast.id, duration, onDismiss]);

  const role = variant === 'danger' || variant === 'warning' ? 'alert' : 'status';

  return (
    <div
      role={role}
      data-variant={variant}
      className={clsx('pos-toast', variant !== 'neutral' && `pos-toast--${variant}`)}
    >
      <div className="pos-toast-message">{toast.message}</div>
      {toast.action ? (
        <button
          type="button"
          className="pos-toast-action"
          onClick={() => {
            toast.action?.onClick();
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="pos-toast-dismiss"
        aria-label={dismissLabel}
        onClick={() => onDismiss(toast.id)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss,
  defaultDurationMs = 4000,
  dismissLabel = 'Dismiss',
  ariaLabel = 'Notifications',
  className,
}: ToastStackProps) {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div className={clsx('pos-toast-stack', className)} aria-live="polite" aria-label={ariaLabel}>
      {toasts.map((toast) => (
        <ToastRow
          key={toast.id}
          toast={toast}
          onDismiss={onDismiss}
          defaultDurationMs={defaultDurationMs}
          dismissLabel={dismissLabel}
        />
      ))}
    </div>
  );
}
