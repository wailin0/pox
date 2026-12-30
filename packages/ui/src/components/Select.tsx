import { clsx } from 'clsx';
import { AlertCircle, ChevronDown } from 'lucide-react';
import { useId } from 'react';
import type { ReactNode, Ref, SelectHTMLAttributes } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: ReactNode | undefined;
  error?: ReactNode | undefined;
  hint?: ReactNode | undefined;
  options?: readonly SelectOption[] | undefined;
  placeholder?: string | undefined;
  containerClassName?: string | undefined;
  ref?: Ref<HTMLSelectElement> | undefined;
}

export function Select({
  id,
  label,
  error,
  hint,
  options,
  placeholder,
  required,
  containerClassName,
  className,
  children,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: SelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const errorId = `${selectId}-error`;
  const hintId = `${selectId}-hint`;

  const describedByParts: string[] = [];
  if (ariaDescribedBy) describedByParts.push(ariaDescribedBy);
  if (hint) describedByParts.push(hintId);
  if (error) describedByParts.push(errorId);
  const describedBy = describedByParts.length > 0 ? describedByParts.join(' ') : undefined;

  return (
    <div className={clsx('pos-field', containerClassName)}>
      {label ? (
        <label htmlFor={selectId} className="pos-field-label">
          <span>{label}</span>
          {required ? (
            <span className="pos-field-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div className="pos-select-wrap">
        <select
          ref={ref}
          id={selectId}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={clsx('pos-select', error && 'pos-select--error', className)}
          {...rest}
        >
          {placeholder !== undefined ? (
            <option value="" disabled={required}>
              {placeholder}
            </option>
          ) : null}
          {options
            ? options.map((opt) => (
                <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                  {opt.label}
                </option>
              ))
            : children}
        </select>

        <span className="pos-select-chevron" aria-hidden="true">
          <ChevronDown size={18} />
        </span>
      </div>

      {hint && !error ? (
        <p id={hintId} className="pos-field-hint">
          {hint}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="pos-field-error">
          <AlertCircle size={15} className="pos-field-error-icon" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}
