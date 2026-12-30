import { clsx } from 'clsx';
import { Delete } from 'lucide-react';

export interface QuickAmountOption {
  label: string;
  amount: number;
}

export interface NumericKeypadLabels {
  keypad?: string | undefined;
  quickAmounts?: string | undefined;
  backspace?: string | undefined;
  clear?: string | undefined;
  decimal?: string | undefined;
}

export interface NumericKeypadProps {
  onDigit: (digit: string) => void;
  onBackspace: () => void;
  onClear: () => void;
  quickAmounts?: readonly QuickAmountOption[] | undefined;
  onQuickAmount?: ((amount: number) => void) | undefined;
  allowDecimal?: boolean | undefined;
  disabled?: boolean | undefined;
  labels?: NumericKeypadLabels | undefined;
  className?: string | undefined;
}

const DIGIT_KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '00', '0'] as const;

export function NumericKeypad({
  onDigit,
  onBackspace,
  onClear,
  quickAmounts,
  onQuickAmount,
  allowDecimal = false,
  disabled = false,
  labels,
  className,
}: NumericKeypadProps) {
  const keypadLabel = labels?.keypad ?? 'Numeric keypad';
  const quickLabel = labels?.quickAmounts ?? 'Quick amounts';
  const backspaceLabel = labels?.backspace ?? 'Backspace';
  const clearLabel = labels?.clear ?? 'Clear';
  const decimalLabel = labels?.decimal ?? 'Decimal point';

  return (
    <div className={clsx('pos-keypad', className)} role="group" aria-label={keypadLabel}>
      {quickAmounts && quickAmounts.length > 0 && onQuickAmount ? (
        <div className="pos-keypad-quick" role="group" aria-label={quickLabel}>
          {quickAmounts.map((option) => (
            <button
              key={`${option.amount}-${option.label}`}
              type="button"
              disabled={disabled}
              className="pos-keypad-quick-btn"
              onClick={() => onQuickAmount(option.amount)}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className="pos-keypad-grid">
        {DIGIT_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            disabled={disabled}
            className="pos-keypad-key"
            onClick={() => onDigit(key)}
          >
            {key}
          </button>
        ))}

        <button
          type="button"
          disabled={disabled}
          aria-label={backspaceLabel}
          className="pos-keypad-key pos-keypad-key--action"
          onClick={onBackspace}
        >
          <Delete size={22} aria-hidden="true" />
        </button>
      </div>

      <div className={clsx('pos-keypad-actions', allowDecimal && 'pos-keypad-actions--split')}>
        {allowDecimal ? (
          <button
            type="button"
            disabled={disabled}
            aria-label={decimalLabel}
            className="pos-keypad-key"
            onClick={() => onDigit('.')}
          >
            .
          </button>
        ) : null}

        <button
          type="button"
          disabled={disabled}
          className="pos-keypad-key pos-keypad-key--action"
          onClick={onClear}
        >
          {clearLabel}
        </button>
      </div>
    </div>
  );
}
