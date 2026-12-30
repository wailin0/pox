import { clsx } from 'clsx';
import type { CSSProperties, HTMLAttributes } from 'react';

export type SkeletonVariant = 'text' | 'rect' | 'circle';

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  variant?: SkeletonVariant | undefined;
  width?: string | number | undefined;
  height?: string | number | undefined;
  lines?: number | undefined;
  label?: string | undefined;
}

function toDimension(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' ? `${value}px` : value;
}

export function Skeleton({
  variant = 'text',
  width,
  height,
  lines = 1,
  label,
  style,
  className,
  ...rest
}: SkeletonProps) {
  const baseStyle: CSSProperties = {
    ...style,
    ...(width !== undefined ? { width: toDimension(width) } : {}),
    ...(height !== undefined ? { height: toDimension(height) } : {}),
  };

  if (variant === 'text' && lines > 1) {
    const count = Math.max(1, Math.floor(lines));
    return (
      <div
        role={label ? 'status' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        aria-busy={label ? true : undefined}
        className={clsx('pos-skeleton-group', className)}
        {...rest}
      >
        {Array.from({ length: count }, (_, idx) => {
          const isLast = idx === count - 1;
          const lineStyle: CSSProperties =
            isLast && width === undefined ? { ...baseStyle, width: '72%' } : baseStyle;
          return <span key={idx} className="pos-skeleton pos-skeleton--text" style={lineStyle} />;
        })}
      </div>
    );
  }

  return (
    <div
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      aria-busy={label ? true : undefined}
      className={clsx('pos-skeleton', `pos-skeleton--${variant}`, className)}
      style={baseStyle}
      {...rest}
    />
  );
}
