import { clsx } from 'clsx';
import type { HTMLAttributes, ReactNode } from 'react';

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode | undefined;
  description: ReactNode;
  action?: ReactNode | undefined;
  icon?: ReactNode | undefined;
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  className,
  ...rest
}: EmptyStateProps) {
  return (
    <div className={clsx('pos-empty', className)} {...rest}>
      {icon ? (
        <span className="pos-empty-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {title ? <h3 className="pos-empty-title">{title}</h3> : null}
      <p className="pos-empty-desc">{description}</p>
      {action ? <div>{action}</div> : null}
    </div>
  );
}
