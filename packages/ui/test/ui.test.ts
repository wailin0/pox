import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  Drawer,
  EmptyState,
  Input,
  MoneyText,
  NumericKeypad,
  Select,
  Skeleton,
  SyncIndicator,
  Table,
  Tabs,
  ToastStack,
  formatMoneyText,
  normalizeBurmeseDigits,
} from '../src/index.js';
import type { TableColumn } from '../src/index.js';

const noop = () => undefined;

describe('@pos/ui components', () => {
  describe('Button', () => {
    it('renders all variants and sizes with default type="button"', () => {
      const variants = ['primary', 'pay', 'secondary', 'ghost', 'danger'] as const;
      for (const variant of variants) {
        const html = renderToStaticMarkup(
          createElement(Button, { variant, size: 'lg' }, 'Pay 2,200 Ks'),
        );
        expect(html).toContain('type="button"');
        expect(html).toContain(`pos-btn--${variant}`);
        expect(html).toContain('pos-btn--lg');
        expect(html).toContain('Pay 2,200 Ks');
      }
    });

    it('keeps content in DOM while loading to preserve width and sets aria-busy', () => {
      const html = renderToStaticMarkup(
        createElement(Button, { variant: 'pay', loading: true }, 'Complete sale'),
      );
      expect(html).toContain('disabled=""');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain('pos-btn-content--hidden');
      expect(html).toContain('pos-btn-spinner');
      expect(html).toContain('Complete sale');
    });

    it('supports disabled state and Burmese text', () => {
      const html = renderToStaticMarkup(
        createElement(Button, { variant: 'primary', disabled: true }, 'ငွေရှင်းမည်'),
      );
      expect(html).toContain('disabled=""');
      expect(html).toContain('ငွေရှင်းမည်');
    });
  });

  describe('Input', () => {
    it('wires label, inputMode, and error accessibility attributes', () => {
      const html = renderToStaticMarkup(
        createElement(Input, {
          id: 'amount',
          label: 'Received amount',
          inputMode: 'decimal',
          error: 'Amount must be greater than zero',
          required: true,
        }),
      );
      expect(html).toContain('for="amount"');
      expect(html).toContain('id="amount"');
      expect(html).toMatch(/inputmode="decimal"/i);
      expect(html).toContain('aria-invalid="true"');
      expect(html).toContain('aria-describedby="amount-error"');
      expect(html).toContain('role="alert"');
      expect(html).toContain('Amount must be greater than zero');
    });

    it('renders hint when there is no error and supports Burmese labels', () => {
      const html = renderToStaticMarkup(
        createElement(Input, {
          id: 'price',
          label: 'ရောင်းဈေး',
          hint: 'မြန်မာကျပ်ဖြင့် ထည့်ပါ',
          disabled: true,
        }),
      );
      expect(html).toContain('ရောင်းဈေး');
      expect(html).toContain('မြန်မာကျပ်ဖြင့် ထည့်ပါ');
      expect(html).toContain('disabled=""');
      expect(html).not.toContain('aria-invalid');
    });

    it('normalizes Burmese digits to ASCII digits', () => {
      expect(normalizeBurmeseDigits('၁၂,၅၀၀.၅၀')).toBe('12,500.50');
      expect(normalizeBurmeseDigits('0912345')).toBe('0912345');
    });
  });

  describe('Select', () => {
    it('renders labeled select options, placeholder, and error state', () => {
      const html = renderToStaticMarkup(
        createElement(Select, {
          id: 'branch',
          label: 'ဆိုင်ခွဲ',
          placeholder: 'Select branch',
          error: 'Branch is required',
          options: [
            { value: 'ygn1', label: 'ရန်ကုန် (၁)' },
            { value: 'mdy1', label: 'မန္တလေး (၁)', disabled: true },
          ],
        }),
      );
      expect(html).toContain('for="branch"');
      expect(html).toContain('aria-invalid="true"');
      expect(html).toContain('role="alert"');
      expect(html).toContain('Branch is required');
      expect(html).toContain('ရန်ကုန် (၁)');
      expect(html).toContain('မန္တလေး (၁)');
    });
  });

  describe('Badge', () => {
    it('renders all variants with explicit text', () => {
      const variants = ['neutral', 'success', 'warning', 'danger', 'info'] as const;
      for (const variant of variants) {
        const html = renderToStaticMarkup(
          createElement(Badge, { variant, children: 'မစစ်ဆေးရသေး' }),
        );
        expect(html).toContain(`pos-badge--${variant}`);
        expect(html).toContain('မစစ်ဆေးရသေး');
      }
    });
  });

  describe('Card', () => {
    it('renders title, subtitle, actions, body, and footer', () => {
      const html = renderToStaticMarkup(
        createElement(
          Card,
          {
            title: 'Today sales',
            subtitle: 'Yangon Main',
            actions: createElement(Button, { size: 'sm' }, 'Export'),
            footer: createElement('span', null, 'Updated 10:42'),
          },
          createElement(MoneyText, { amount: 125000, size: 'total' }),
        ),
      );
      expect(html).toContain('Today sales');
      expect(html).toContain('Yangon Main');
      expect(html).toContain('Export');
      expect(html).toContain('125,000 Ks');
      expect(html).toContain('Updated 10:42');
    });
  });

  describe('Alert', () => {
    it('uses role="alert" for warning/danger and role="status" for info/success', () => {
      const dangerHtml = renderToStaticMarkup(
        createElement(
          Alert,
          {
            variant: 'danger',
            title: 'Storage full',
            action: createElement(Button, { size: 'sm' }, 'Back up'),
          },
          'Free space, then tap Pay again.',
        ),
      );
      expect(dangerHtml).toContain('role="alert"');
      expect(dangerHtml).toContain('pos-alert--danger');
      expect(dangerHtml).toContain('Back up');

      const infoHtml = renderToStaticMarkup(
        createElement(Alert, { variant: 'info' }, 'အင်တာနက်ချိတ်ဆက်မှု လိုအပ်ပါသည်'),
      );
      expect(infoHtml).toContain('role="status"');
      expect(infoHtml).toContain('အင်တာနက်ချိတ်ဆက်မှု လိုအပ်ပါသည်');
    });
  });

  describe('Dialog & Drawer', () => {
    it('renders nothing when closed and accessible modal markup when open', () => {
      expect(
        renderToStaticMarkup(
          createElement(Dialog, {
            open: false,
            onClose: noop,
            title: 'Void sale',
            children: 'Confirm?',
          }),
        ),
      ).toBe('');

      const dialogHtml = renderToStaticMarkup(
        createElement(Dialog, {
          open: true,
          onClose: noop,
          title: 'Void sale',
          description: 'This creates a reversal record.',
          closeLabel: 'ပိတ်မည်',
          footer: createElement(Button, { variant: 'danger' }, 'Confirm void'),
          children: 'Receipt YGN1-D02-0042',
        }),
      );
      expect(dialogHtml).toContain('role="dialog"');
      expect(dialogHtml).toContain('aria-modal="true"');
      expect(dialogHtml).toContain('aria-labelledby=');
      expect(dialogHtml).toContain('aria-describedby=');
      expect(dialogHtml).toContain('aria-label="ပိတ်မည်"');
      expect(dialogHtml).toContain('Confirm void');

      const drawerHtml = renderToStaticMarkup(
        createElement(Drawer, {
          open: true,
          onClose: noop,
          side: 'bottom',
          title: 'Sync status',
          children: '12 waiting to send',
        }),
      );
      expect(drawerHtml).toContain('role="dialog"');
      expect(drawerHtml).toContain('aria-modal="true"');
      expect(drawerHtml).toContain('pos-drawer--bottom');
      expect(drawerHtml).toContain('12 waiting to send');
    });
  });

  describe('Tabs', () => {
    it('renders tablist, selected tab state, disabled tab, and tabpanel', () => {
      const html = renderToStaticMarkup(
        createElement(Tabs, {
          ariaLabel: 'Product categories',
          value: 'drinks',
          onChange: noop,
          items: [
            { id: 'all', label: 'အားလုံး', panel: createElement('div', null, 'All items') },
            { id: 'drinks', label: 'အချိုရည်', panel: createElement('div', null, 'Drinks list') },
            { id: 'snacks', label: 'မုန့်', disabled: true },
          ],
        }),
      );
      expect(html).toContain('role="tablist"');
      expect(html).toContain('aria-label="Product categories"');
      expect(html).toContain('role="tab"');
      expect(html).toContain('aria-selected="true"');
      expect(html).toContain('aria-selected="false"');
      expect(html).toContain('role="tabpanel"');
      expect(html).toContain('Drinks list');
      expect(html).toContain('disabled=""');
    });
  });

  describe('Table', () => {
    interface SaleRow {
      id: string;
      receipt: string;
      total: number;
    }
    const columns: readonly TableColumn<SaleRow>[] = [
      { key: 'receipt', header: 'Receipt', render: (r) => r.receipt },
      {
        key: 'total',
        header: 'Total',
        numeric: true,
        render: (r) => createElement(MoneyText, { amount: r.total }),
      },
    ];

    it('renders sticky headers, numeric alignment, and clickable rows', () => {
      const html = renderToStaticMarkup(
        createElement(Table<SaleRow>, {
          columns,
          rows: [{ id: '1', receipt: 'YGN1-0001', total: 4500 }],
          getRowKey: (r) => r.id,
          onRowClick: noop,
          caption: 'Recent sales',
        }),
      );
      expect(html).toContain('pos-table--sticky');
      expect(html).toContain('pos-table-cell--right');
      expect(html).toContain('tabular-nums');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('YGN1-0001');
      expect(html).toContain('4,500 Ks');
    });

    it('renders emptyState when rows are empty', () => {
      const html = renderToStaticMarkup(
        createElement(Table<SaleRow>, {
          columns,
          rows: [],
          getRowKey: (r) => r.id,
          emptyState: createElement(EmptyState, {
            description: 'No products yet. Add your first product.',
            action: createElement(Button, { variant: 'primary' }, 'Add product'),
          }),
        }),
      );
      expect(html).toContain('No products yet. Add your first product.');
      expect(html).toContain('Add product');
    });
  });

  describe('Skeleton', () => {
    it('renders multiple lines and accessible loading status when labeled', () => {
      const html = renderToStaticMarkup(
        createElement(Skeleton, { lines: 3, label: 'Loading products' }),
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-label="Loading products"');
      expect(html).toContain('aria-busy="true"');
      expect(html.match(/pos-skeleton--text/g)?.length).toBe(3);
    });
  });

  describe('MoneyText', () => {
    it('formats MMK in English and Burmese plus decimal currencies without float drift', () => {
      expect(formatMoneyText(12500)).toBe('12,500 Ks');
      expect(formatMoneyText(-500)).toBe('-500 Ks');
      expect(formatMoneyText(12500, { locale: 'my' })).toBe('12,500 ကျပ်');
      expect(formatMoneyText(12500, { locale: 'my', burmeseDigits: true })).toBe('၁၂,၅၀၀ ကျပ်');
      expect(formatMoneyText(1250, { currencyCode: 'USD', currencyExponent: 2 })).toBe('12.50 USD');
      expect(formatMoneyText(5, { currencyCode: 'USD', currencyExponent: 2 })).toBe('0.05 USD');
    });

    it('renders tabular-nums and size token classes', () => {
      const html = renderToStaticMarkup(
        createElement(MoneyText, { amount: 2800, size: 'change', locale: 'my' }),
      );
      expect(html).toContain('tabular-nums');
      expect(html).toContain('pos-text-change');
      expect(html).toContain('2,800 ကျပ်');
    });
  });

  describe('NumericKeypad', () => {
    it('renders 00, digits, backspace, clear, decimal, and quick amounts', () => {
      const html = renderToStaticMarkup(
        createElement(NumericKeypad, {
          onDigit: noop,
          onBackspace: noop,
          onClear: noop,
          allowDecimal: true,
          onQuickAmount: noop,
          quickAmounts: [
            { label: 'Exact', amount: 2200 },
            { label: '5,000', amount: 5000 },
          ],
          labels: { clear: 'ရှင်းမည်', backspace: 'ဖျက်မည်' },
        }),
      );
      expect(html).toContain('role="group"');
      expect(html).toContain('>00<');
      expect(html).toContain('Exact');
      expect(html).toContain('5,000');
      expect(html).toContain('aria-label="ဖျက်မည်"');
      expect(html).toContain('ရှင်းမည်');
      expect(html).toContain('>.<');
    });
  });

  describe('SyncIndicator', () => {
    it('renders interactive sync button with pending count and non-interactive status', () => {
      const buttonHtml = renderToStaticMarkup(
        createElement(SyncIndicator, {
          state: 'offline',
          label: 'Offline. 12 saved on this device',
          pendingCount: 12,
          onClick: noop,
        }),
      );
      expect(buttonHtml).toContain('<button');
      expect(buttonHtml).toContain('pos-sync--neutral');
      expect(buttonHtml).toContain('data-sync-state="offline"');
      expect(buttonHtml).toContain('pos-sync-count');
      expect(buttonHtml).toContain('>12<');

      const statusHtml = renderToStaticMarkup(
        createElement(SyncIndicator, {
          state: 'synced',
          label: 'အားလုံး စင့်ခ်လုပ်ပြီး 10:42',
        }),
      );
      expect(statusHtml).toContain('role="status"');
      expect(statusHtml).toContain('pos-sync--success');
      expect(statusHtml).toContain('အားလုံး စင့်ခ်လုပ်ပြီး 10:42');
    });
  });

  describe('ToastStack', () => {
    it('renders empty when no toasts and accessible status/alert items when present', () => {
      expect(renderToStaticMarkup(createElement(ToastStack, { toasts: [], onDismiss: noop }))).toBe(
        '',
      );

      const html = renderToStaticMarkup(
        createElement(ToastStack, {
          onDismiss: noop,
          dismissLabel: 'ပိတ်မည်',
          toasts: [
            {
              id: 't1',
              variant: 'success',
              message: 'Saved on this device',
              action: { label: 'Undo', onClick: noop },
            },
            {
              id: 't2',
              variant: 'warning',
              message: 'လက်ကျန်နည်းနေပါသည်',
            },
          ],
        }),
      );
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('role="status"');
      expect(html).toContain('role="alert"');
      expect(html).toContain('Undo');
      expect(html).toContain('aria-label="ပိတ်မည်"');
      expect(html).toContain('လက်ကျန်နည်းနေပါသည်');
    });
  });
});
