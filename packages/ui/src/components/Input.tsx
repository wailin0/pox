import { clsx } from 'clsx';
import { AlertCircle } from 'lucide-react';
import { useId } from 'react';
import type { InputHTMLAttributes, ReactNode, Ref } from 'react';

const BURMESE_ZERO_CODE = 0x1040;
const BURMESE_NINE_CODE = 0x1049;

/**
 * Converts Myanmar digits (၀-၉) to ASCII digits (0-9) while leaving all other
 * characters intact. Safe for decimal/amount inputs that accept Burmese digits.
 */
export function normalizeBurmeseDigits(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= BURMESE_ZERO_CODE && code <= BURMESE_NINE_CODE) {
      out += String(code - BURMESE_ZERO_CODE);
    } else {
      out += input.charAt(i);
    }
  }
  return out;
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode | undefined;
  error?: ReactNode | undefined;
  hint?: ReactNode | undefined;
  leadingAddon?: ReactNode | undefined;
  trailingAddon?: ReactNode | undefined;
  containerClassName?: string | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function Input({
  id,
  label,
  error,
  hint,
  required,
  leadingAddon,
  trailingAddon,
  containerClassName,
  className,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  const describedByParts: string[] = [];
  if (ariaDescribedBy) describedByParts.push(ariaDescribedBy);
  if (hint) describedByParts.push(hintId);
  if (error) describedByParts.push(errorId);
  const describedBy = describedByParts.length > 0 ? describedByParts.join(' ') : undefined;

  return (
    <div className={clsx('pos-field', containerClassName)}>
      {label ? (
        <label htmlFor={inputId} className="pos-field-label">
          <span>{label}</span>
          {required ? (
            <span className="pos-field-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div className="pos-input-wrap">
        {leadingAddon ? (
          <span className="pos-input-addon pos-input-addon--leading" aria-hidden="true">
            {leadingAddon}
          </span>
        ) : null}

        <input
          ref={ref}
          id={inputId}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={clsx(
            'pos-input',
            error && 'pos-input--error',
            leadingAddon && 'pos-input--has-leading',
            trailingAddon && 'pos-input--has-trailing',
            className,
          )}
          {...rest}
        />

        {trailingAddon ? (
          <span className="pos-input-addon pos-input-addon--trailing" aria-hidden="true">
            {trailingAddon}
          </span>
        ) : null}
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
