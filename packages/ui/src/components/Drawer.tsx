import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';

export type DrawerSide = 'right' | 'left' | 'bottom';
export type DrawerWidth = 'sm' | 'md' | 'lg';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode | undefined;
  side?: DrawerSide | undefined;
  width?: DrawerWidth | undefined;
  children: ReactNode;
  footer?: ReactNode | undefined;
  closeLabel?: string | undefined;
  closeOnBackdropClick?: boolean | undefined;
  closeOnEscape?: boolean | undefined;
  hideCloseButton?: boolean | undefined;
  className?: string | undefined;
}

export function Drawer({
  open,
  onClose,
  title,
  description,
  side = 'right',
  width = 'md',
  children,
  footer,
  closeLabel = 'Close',
  closeOnBackdropClick = true,
  closeOnEscape = true,
  hideCloseButton = false,
  className,
}: DrawerProps) {
  const titleId = useId();
  const descriptionId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    drawerRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closeOnEscape) {
        event.preventDefault();
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [open, closeOnEscape, onClose]);

  if (!open) {
    return null;
  }

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    if (closeOnBackdropClick && event.target === event.currentTarget) {
      onClose();
    }
  };

  return (
    <div
      className={clsx('pos-overlay', `pos-overlay--drawer-${side}`)}
      onClick={handleBackdropClick}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        data-side={side}
        tabIndex={-1}
        className={clsx('pos-drawer', `pos-drawer--${side}`, `pos-drawer--${width}`, className)}
      >
        <div className="pos-drawer-header">
          <div>
            <h2 id={titleId} className="pos-drawer-title">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="pos-drawer-description">
                {description}
              </p>
            ) : null}
          </div>
          {!hideCloseButton ? (
            <button
              type="button"
              className="pos-icon-close"
              onClick={onClose}
              aria-label={closeLabel}
            >
              <X size={20} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="pos-drawer-body">{children}</div>

        {footer ? <div className="pos-drawer-footer">{footer}</div> : null}
      </div>
    </div>
  );
}
