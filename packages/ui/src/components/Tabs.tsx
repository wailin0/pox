import { clsx } from 'clsx';
import { useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface TabItem {
  id: string;
  label: ReactNode;
  badge?: ReactNode | undefined;
  disabled?: boolean | undefined;
  panel?: ReactNode | undefined;
}

export interface TabsProps {
  items: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel?: string | undefined;
  className?: string | undefined;
}

export function Tabs({ items, value, onChange, ariaLabel, className }: TabsProps) {
  const prefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeItem = items.find((item) => item.id === value) ?? items[0];
  const hasPanels = items.some((item) => item.panel !== undefined);

  const focusAndSelect = (index: number) => {
    const target = items[index];
    if (!target || target.disabled) return;
    tabRefs.current[index]?.focus();
    onChange(target.id);
  };

  const findNextEnabledIndex = (start: number, step: 1 | -1): number => {
    const total = items.length;
    if (total === 0) return -1;
    for (let offset = 1; offset <= total; offset += 1) {
      const idx = (start + offset * step + total) % total;
      if (!items[idx]?.disabled) {
        return idx;
      }
    }
    return -1;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = findNextEnabledIndex(index, 1);
      if (next !== -1) focusAndSelect(next);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = findNextEnabledIndex(index, -1);
      if (prev !== -1) focusAndSelect(prev);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const first = items.findIndex((item) => !item.disabled);
      if (first !== -1) focusAndSelect(first);
    } else if (event.key === 'End') {
      event.preventDefault();
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (!items[i]?.disabled) {
          focusAndSelect(i);
          break;
        }
      }
    }
  };

  return (
    <div className={clsx('pos-tabs', className)}>
      <div role="tablist" aria-label={ariaLabel} className="pos-tabs-list">
        {items.map((item, index) => {
          const isSelected = item.id === activeItem?.id;
          const tabId = `${prefix}-tab-${item.id}`;
          const panelId = `${prefix}-panel-${item.id}`;
          return (
            <button
              key={item.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              id={tabId}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={hasPanels ? panelId : undefined}
              tabIndex={isSelected ? 0 : -1}
              disabled={item.disabled}
              className={clsx('pos-tab', isSelected && 'pos-tab--active')}
              onClick={() => onChange(item.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              <span>{item.label}</span>
              {item.badge !== undefined ? <span>{item.badge}</span> : null}
            </button>
          );
        })}
      </div>

      {hasPanels && activeItem ? (
        <div
          id={`${prefix}-panel-${activeItem.id}`}
          role="tabpanel"
          aria-labelledby={`${prefix}-tab-${activeItem.id}`}
          tabIndex={0}
        >
          {activeItem.panel}
        </div>
      ) : null}
    </div>
  );
}
