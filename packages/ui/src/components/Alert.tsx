import { clsx } from 'clsx';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { HTMLAttributes, ReactNode } from 'react';

export type AlertVariant = 'info' | 'warning' | 'danger' | 'success';

export interface AlertProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  variant?: AlertVariant | undefined;
  title?: ReactNode | undefined;
  action?: ReactNode | undefined;
  icon?: ReactNode | undefined;
  children?: ReactNode | undefined;
}

function defaultAlertIcon(variant: AlertVariant): ReactNode {
  switch (variant) {
    case 'warning':
      return <AlertTriangle size={20} />;
    case 'danger':
      return <AlertCircle size={20} />;
    case 'success':
      return <CheckCircle2 size={20} />;
    case 'info':
      return <Info size={20} />;
  }
}

export function Alert({
  variant = 'info',
  title,
  action,
  icon,
  role,
  className,
  children,
  ...rest
}: AlertProps) {
  const computedRole = role ?? (variant === 'danger' || variant === 'warning' ? 'alert' : 'status');

  return (
    <div
      role={computedRole}
      data-variant={variant}
      className={clsx('pos-alert', `pos-alert--${variant}`, className)}
      {...rest}
    >
      <span className="pos-alert-icon" aria-hidden="true">
        {icon ?? defaultAlertIcon(variant)}
      </span>
      <div className="pos-alert-content">
        {title ? <p className="pos-alert-title">{title}</p> : null}
        {children !== undefined ? <div className="pos-alert-body">{children}</div> : null}
      </div>
      {action ? <div className="pos-alert-action">{action}</div> : null}
    </div>
  );
}
