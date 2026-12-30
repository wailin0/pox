import { clsx } from 'clsx';
import { Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';

export type ButtonVariant = 'primary' | 'pay' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  loading?: boolean | undefined;
  fullWidth?: boolean | undefined;
  leftIcon?: ReactNode | undefined;
  rightIcon?: ReactNode | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  fullWidth = false,
  leftIcon,
  rightIcon,
  disabled,
  type = 'button',
  className,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading ? true : undefined}
      data-variant={variant}
      data-size={size}
      className={clsx(
        'pos-btn',
        `pos-btn--${variant}`,
        `pos-btn--${size}`,
        fullWidth && 'pos-btn--full',
        className,
      )}
      {...rest}
    >
      <span
        className={clsx('pos-btn-content', loading && 'pos-btn-content--hidden')}
        aria-hidden={loading ? true : undefined}
      >
        {leftIcon ? <span aria-hidden="true">{leftIcon}</span> : null}
        <span>{children}</span>
        {rightIcon ? <span aria-hidden="true">{rightIcon}</span> : null}
      </span>
      {loading ? (
        <span className="pos-btn-spinner" aria-hidden="true">
          <Loader2 size={18} className="pos-spin" />
        </span>
      ) : null}
    </button>
  );
}
