import { describe, expect, it } from 'vitest';
import {
  buildEscPosBytes,
  escapeHtml,
  formatQtyMilli,
  formatReceiptAmount,
  printReceipt,
  renderReceiptHtml,
  renderReceiptText,
  type ReceiptData,
} from '../src/index.js';

function makeBaseReceipt(overrides: Partial<ReceiptData> = {}): ReceiptData {
  return {
    shopName: 'Shwe Min Retail',
    branchName: 'Yangon Downtown',
    branchAddress: 'No. 42, Pansodan St, Kyauktada',
    branchPhone: '+959421000111',
    receiptNumber: 'YGN-D01-000124',
    occurredAt: '2026-12-29T08:05:00.000Z', // 14:35 in Asia/Yangon (UTC+06:30)
    businessDate: '2026-12-29',
    timeZone: 'Asia/Yangon',
    cashierName: 'Su Su',
    currencyCode: 'MMK',
    currencyExponent: 0,
    items: [
      {
        productName: 'Jasmine Rice',
        variantName: '5kg',
        unitName: 'bag',
        qtyMilli: 2_000,
        unitPrice: 12_500,
        grossAmount: 25_000,
        discountAmount: 0,
        taxAmount: 0,
        netTotal: 25_000,
      },
    ],
    subtotal: 25_000,
    lineDiscountTotal: 0,
    orderDiscountTotal: 0,
    taxTotal: 0,
    taxAdded: 0,
    roundingAmount: 0,
    total: 25_000,
    paidTotal: 25_000,
    creditAmount: 0,
    payments: [
      {
        method: 'CASH',
        amount: 25_000,
        tendered: 30_000,
        changeGiven: 5_000,
        verificationStatus: 'NOT_REQUIRED',
      },
    ],
    language: 'en',
    ...overrides,
  };
}

describe('escapeHtml', () => {
  it('escapes all HTML special characters strictly', () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );
  });
});

describe('formatReceiptAmount & formatQtyMilli', () => {
  it('formats MMK in English and Burmese without decimals', () => {
    expect(formatReceiptAmount(12_500, 'MMK', 0, 'en')).toBe('12,500 Ks');
    expect(formatReceiptAmount(12_500, 'MMK', 0, 'my')).toBe('12,500 ကျပ်');
    expect(formatReceiptAmount(-500, 'MMK', 0, 'en')).toBe('-500 Ks');
    expect(formatReceiptAmount(-500, 'MMK', 0, 'my')).toBe('-500 ကျပ်');
    expect(formatReceiptAmount(0, 'MMK', 0, 'en')).toBe('0 Ks');
  });

  it('formats currencies with non-zero exponents using exact integer math', () => {
    expect(formatReceiptAmount(1250, 'USD', 2, 'en')).toBe('12.50 USD');
    expect(formatReceiptAmount(-505, 'USD', 2, 'my')).toBe('-5.05 USD');
    expect(formatReceiptAmount(5, 'USD', 2, 'en')).toBe('0.05 USD');
  });

  it('formats qtyMilli without floating-point artifacts', () => {
    expect(formatQtyMilli(1_000)).toBe('1');
    expect(formatQtyMilli(2_500)).toBe('2.5');
    expect(formatQtyMilli(1_250)).toBe('1.25');
    expect(formatQtyMilli(375)).toBe('0.375');
  });
});

describe('HTML XSS escaping in renderReceiptHtml', () => {
  it('escapes malicious script tags and quotes across all user-supplied fields', () => {
    const xssReceipt = makeBaseReceipt({
      shopName: `<script>alert("shop")</script> & 'Co'`,
      branchName: `<img src=x onerror=alert(1)>`,
      branchAddress: `<b>Addr</b>\n"Line 2"`,
      headerText: `<script>evilHeader()</script>`,
      footerText: `Thanks <svg onload="pwn()"> 'all'`,
      customerName: `Daw <script>alert('cust')</script>`,
      cashierName: `Mg <b>Cashier</b>`,
      items: [
        {
          productName: `<script>alert('prod')</script>Tea`,
          variantName: `"500g" & <bag>`,
          unitName: `<pack>`,
          qtyMilli: 1_000,
          unitPrice: 5_000,
          grossAmount: 5_000,
          discountAmount: 0,
          taxAmount: 0,
          netTotal: 5_000,
        },
      ],
      payments: [
        {
          method: 'KBZPAY',
          amount: 5_000,
          verificationStatus: 'CASHIER_CONFIRMED',
          reference: `<script>ref()</script>"123"`,
        },
      ],
    });

    const html = renderReceiptHtml(xssReceipt, '80mm');

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('<svg ');
    expect(html).toContain(
      '&lt;script&gt;alert(&quot;shop&quot;)&lt;/script&gt; &amp; &#39;Co&#39;',
    );
    expect(html).toContain('&lt;script&gt;evilHeader()&lt;/script&gt;');
    expect(html).toContain('Thanks &lt;svg onload=&quot;pwn()&quot;&gt; &#39;all&#39;');
    expect(html).toContain('Daw &lt;script&gt;alert(&#39;cust&#39;)&lt;/script&gt;');
    expect(html).toContain('&lt;script&gt;alert(&#39;prod&#39;)&lt;/script&gt;Tea');
    expect(html).toContain('&lt;script&gt;ref()&lt;/script&gt;&quot;123&quot;');
  });

  it('emits @page sizing, Noto Sans Myanmar stack, tabular-nums, and :lang(my) line-height', () => {
    const html58 = renderReceiptHtml(makeBaseReceipt(), '58mm');
    const html80 = renderReceiptHtml(makeBaseReceipt({ language: 'my' }), '80mm');

    expect(html58).toContain('@page { size: 58mm auto; margin: 0; }');
    expect(html58).toContain("'Noto Sans Myanmar', 'Noto Sans'");
    expect(html58).toContain('font-variant-numeric: tabular-nums');
    expect(html58).toContain(':lang(my) { line-height: 1.75; }');
    expect(html58).toContain('<html lang="en">');

    expect(html80).toContain('@page { size: 80mm auto; margin: 0; }');
    expect(html80).toContain('<html lang="my">');
  });
});

describe('58mm vs 80mm text width formatting', () => {
  it('uses 32-char lines for 58mm and 48-char lines for 80mm', () => {
    const receipt = makeBaseReceipt({
      headerText: 'Fresh Myanmar groceries every day for your family',
      footerText: 'Thank you for shopping with us!',
    });

    const text58 = renderReceiptText(receipt, '58mm');
    const text80 = renderReceiptText(receipt, '80mm');

    const lines58 = text58.split('\n');
    const lines80 = text80.split('\n');

    expect(lines58).toContain('-'.repeat(32));
    expect(lines58).toContain('='.repeat(32));
    expect(lines80).toContain('-'.repeat(48));
    expect(lines80).toContain('='.repeat(48));

    // Verify all lines respect column boundaries
    for (const line of lines58) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    for (const line of lines80) {
      expect(line.length).toBeLessThanOrEqual(48);
    }

    // Verify branch timeZone (Asia/Yangon = UTC+06:30 -> 14:35)
    expect(text80).toContain('29 Dec 2026 14:35');
  });
});

describe('Bilingual rendering (en & my)', () => {
  it('renders Burmese receipt labels, Burmese product names, and ကျပ် amounts', () => {
    const myReceipt = makeBaseReceipt({
      language: 'my',
      shopName: 'ရွှေမင်း စတိုး',
      branchName: 'ရန်ကုန် မြို့လယ်',
      cashierName: 'မစုစု',
      customerName: 'ဦးကျော်',
      footerText: 'ကျေးဇူးတင်ပါသည်',
      items: [
        {
          productName: 'ပေါ်ဆန်းမွှေး ဆန်',
          variantName: '၅ ကီလို',
          unitName: 'အိတ်',
          qtyMilli: 1_000,
          unitPrice: 18_500,
          grossAmount: 18_500,
          discountAmount: 0,
          taxAmount: 0,
          netTotal: 18_500,
        },
      ],
      subtotal: 18_500,
      total: 18_500,
      paidTotal: 18_500,
      payments: [
        {
          method: 'KBZPAY',
          amount: 18_500,
          verificationStatus: 'CASHIER_CONFIRMED',
        },
      ],
      isReprint: true,
      savedLocallyOnly: true,
    });

    const text = renderReceiptText(myReceipt, '80mm');
    const html = renderReceiptHtml(myReceipt, '80mm');

    expect(text).toContain('ရွှေမင်း စတိုး');
    expect(text).toContain('ပေါ်ဆန်းမွှေး ဆန်');
    expect(text).toContain('18,500 ကျပ်');
    expect(text).toContain('29 ဒီဇင်ဘာ 2026 14:35');
    expect(text).toContain('ပြန်လည်ထုတ်ယူသော ပြေစာ');
    expect(text).toContain('ငွေကိုင်အတည်ပြုပြီး');
    expect(text).toContain('စက်တွင်သိမ်းဆည်းပြီး');
    expect(text).toContain('ကျေးဇူးတင်ပါသည်');

    expect(html).toContain('18,500 ကျပ်');
    expect(html).toContain('ပြန်လည်ထုတ်ယူသော ပြေစာ');
    expect(html).toContain('ငွေကိုင်အတည်ပြုပြီး');
  });
});

describe('Complex sales: split payments, verification statuses, credit, discounts, tax, rounding, reprint, offline', () => {
  it('renders every commercial detail clearly in both text and HTML', () => {
    const complexReceipt = makeBaseReceipt({
      customerName: 'U Aung Kyaw',
      isReprint: true,
      savedLocallyOnly: true,
      footerText: 'Goods sold are exchangeable within 7 days.',
      items: [
        {
          productName: 'Cooking Oil',
          variantName: '2L',
          unitName: 'btl',
          qtyMilli: 1_500,
          unitPrice: 10_000,
          grossAmount: 15_000,
          discountAmount: 1_000,
          taxAmount: 700,
          netTotal: 14_700,
        },
      ],
      subtotal: 15_000,
      lineDiscountTotal: 1_000,
      orderDiscountTotal: 500,
      taxTotal: 700,
      taxAdded: 700,
      roundingAmount: -50,
      total: 14_150,
      paidTotal: 11_150,
      creditAmount: 3_000,
      payments: [
        {
          method: 'CASH',
          amount: 5_150,
          tendered: 6_000,
          changeGiven: 850,
          verificationStatus: 'NOT_REQUIRED',
        },
        {
          method: 'KBZPAY',
          amount: 4_000,
          verificationStatus: 'CASHIER_CONFIRMED',
          reference: 'KBZ-99812',
        },
        {
          method: 'WAVEPAY',
          amount: 2_000,
          verificationStatus: 'UNVERIFIED',
          reference: 'WAVE-4410',
        },
      ],
    });

    const text = renderReceiptText(complexReceipt, '80mm');
    const html = renderReceiptHtml(complexReceipt, '80mm');

    // Reprint & offline banners
    expect(text).toContain('*** REPRINT ***');
    expect(text).toContain('Saved on device (pending sync)');
    expect(html).toContain('reprint-banner');
    expect(html).toContain('Saved on device (pending sync)');

    // Discounts, tax, rounding, total
    expect(text).toContain('1.5 btl x 10,000 Ks');
    expect(text).toContain('Line Discount');
    expect(text).toContain('-1,000 Ks');
    expect(text).toContain('Order Discount');
    expect(text).toContain('-500 Ks');
    expect(text).toContain('Tax');
    expect(text).toContain('700 Ks');
    expect(text).toContain('Rounding');
    expect(text).toContain('-50 Ks');
    expect(text).toContain('14,150 Ks');

    // Split payments, tendered/change, verification badges, credit due
    expect(text).toContain('Tendered');
    expect(text).toContain('6,000 Ks');
    expect(text).toContain('Change');
    expect(text).toContain('850 Ks');
    expect(text).toContain('KBZPay');
    expect(text).toContain('[Cashier confirmed]');
    expect(text).toContain('Ref: KBZ-99812');
    expect(text).toContain('WavePay');
    expect(text).toContain('[UNVERIFIED]');
    expect(text).toContain('Ref: WAVE-4410');
    expect(text).toContain('Paid');
    expect(text).toContain('11,150 Ks');
    expect(text).toContain('Credit Due');
    expect(text).toContain('3,000 Ks');

    // HTML verification badges differentiate UNVERIFIED from CASHIER_CONFIRMED
    expect(html).toContain('badge badge-verified');
    expect(html).toContain('Cashier confirmed');
    expect(html).toContain('badge badge-unverified');
    expect(html).toContain('UNVERIFIED');
    expect(html).toContain('Credit Due');
  });

  it('shows positive cash rounding with a leading plus sign and inclusive tax label', () => {
    const receipt = makeBaseReceipt({
      taxTotal: 1_190,
      taxAdded: 0,
      roundingAmount: 50,
      total: 25_050,
      paidTotal: 25_050,
    });

    const text = renderReceiptText(receipt, '58mm');
    expect(text).toContain('Tax (incl.)');
    expect(text).toContain('1,190 Ks');
    expect(text).toContain('+50 Ks');
  });
});

describe('buildEscPosBytes', () => {
  it('starts with ESC @ init, includes alignment/bold/UTF-8 text, and ends with partial cut', () => {
    const receipt = makeBaseReceipt({
      shopName: 'Shwe Min ရွှေမင်း',
      isReprint: true,
      savedLocallyOnly: true,
      footerText: 'Thank you!',
    });

    const bytes = buildEscPosBytes(receipt, '58mm');

    expect(bytes).toBeInstanceOf(Uint8Array);
    // Starts with ESC @ (0x1B 0x40)
    expect(bytes[0]).toBe(0x1b);
    expect(bytes[1]).toBe(0x40);

    // Ends with partial cut GS V 66 0 (0x1D 0x56 0x42 0x00)
    const len = bytes.length;
    expect(bytes[len - 4]).toBe(0x1d);
    expect(bytes[len - 3]).toBe(0x56);
    expect(bytes[len - 2]).toBe(0x42);
    expect(bytes[len - 1]).toBe(0x00);

    // Contains UTF-8 decoded content including Burmese shop name & receipt number
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toContain('Shwe Min ရွှေမင်း');
    expect(decoded).toContain('YGN-D01-000124');
    expect(decoded).toContain('25,000 Ks');
    expect(decoded).toContain('REPRINT');
    expect(decoded).toContain('Saved on device');
  });
});

describe('printReceipt', () => {
  it('fails gracefully in non-DOM (Node/SSR) environments without throwing', async () => {
    const result = await printReceipt(makeBaseReceipt(), '80mm');
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
