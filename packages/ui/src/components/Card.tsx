import { clsx } from 'clsx';
import type { HTMLAttributes, ReactNode } from 'react';

export type CardPadding = 'none' | 'sm' | 'md' | 'lg';

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode | undefined;
  subtitle?: ReactNode | undefined;
  actions?: ReactNode | undefined;
  footer?: ReactNode | undefined;
  padding?: CardPadding | undefined;
  interactive?: boolean | undefined;
  children?: ReactNode | undefined;
}

export function Card({
  title,
  subtitle,
  actions,
  footer,
  padding = 'md',
  interactive = false,
  className,
  children,
  ...rest
}: CardProps) {
  const hasHeader = Boolean(title || subtitle || actions);

  return (
    <div className={clsx('pos-card', interactive && 'pos-card--interactive', className)} {...rest}>
      {hasHeader ? (
        <div className="pos-card-header">
          <div className="pos-card-titles">
            {title ? <h3 className="pos-card-title">{title}</h3> : null}
            {subtitle ? <p className="pos-card-subtitle">{subtitle}</p> : null}
          </div>
          {actions ? <div className="pos-card-actions">{actions}</div> : null}
        </div>
      ) : null}

      {children !== undefined ? (
        <div className={clsx(`pos-card-body--${padding}`)}>{children}</div>
      ) : null}

      {footer ? <div className="pos-card-footer">{footer}</div> : null}
    </div>
  );
}
