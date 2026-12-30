import {
  BOOTSTRAP_STATES,
  CASH_MOVEMENT_TYPES,
  CASH_SESSION_STATUSES,
  CONFLICT_RESOLUTIONS,
  CONFLICT_SEVERITIES,
  CONFLICT_STATUSES,
  CONFLICT_TYPES,
  CUSTOMER_TRANSACTION_TYPES,
  DEVICE_ACCESS_MODES,
  DEVICE_STATUSES,
  INVENTORY_MOVEMENT_TYPES,
  MEMBER_STATUSES,
  OUTBOX_STATUSES,
  PAYMENT_METHODS,
  PURCHASE_STATUSES,
  QUARANTINE_DECISIONS,
  QUARANTINE_UPLOAD_STATUSES,
  SALE_RETURN_STATUSES,
  STOCK_ADJUSTMENT_REASON_CODES,
  STOCK_TRANSFER_STATUSES,
  SUBSCRIPTION_PAYMENT_METHODS,
  SUBSCRIPTION_PAYMENT_STATUSES,
  SUBSCRIPTION_STATUSES,
  SUPPLIER_TRANSACTION_TYPES,
  SYNC_RESULT_STATUSES,
  VERIFICATION_STATUSES,
} from '@pos/validation';
import { describe, expect, it } from 'vitest';

import {
  API_ERROR_CODES,
  NAMESPACES,
  RESOURCES,
  SUPPORTED_LOCALES,
  SYNC_STATES,
  compareMyanmar,
  formatDate,
  formatDateTime,
  formatMoney,
  formatQuantity,
  fromBurmeseDigits,
  initPosI18n,
  isLikelyZawgyi,
  normalizeMyanmarPhone,
  normalizeSearchText,
  parseMoneyInput,
  resolveLocale,
  toBurmeseDigits,
  translate,
  zawgyiToUnicode,
  type Locale,
} from '../src/index.js';

function collectLeafEntries(obj: Record<string, unknown>, prefix = ''): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      entries.push([fullKey, value]);
    } else if (typeof value === 'object' && value !== null) {
      entries.push(...collectLeafEntries(value as Record<string, unknown>, fullKey));
    } else {
      throw new Error(`Unexpected non-string leaf at ${fullKey}: ${typeof value}`);
    }
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

function extractPlaceholders(value: string): string[] {
  const matches = value.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g);
  return Array.from(matches, (m) => m[1] ?? '').sort();
}

describe('locale catalogs', () => {
  it('has exact key parity and placeholder parity between en and my across all 10 namespaces', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'my']);
    expect(NAMESPACES).toHaveLength(10);

    for (const ns of NAMESPACES) {
      const enEntries = collectLeafEntries(RESOURCES.en[ns] as unknown as Record<string, unknown>);
      const myEntries = collectLeafEntries(RESOURCES.my[ns] as unknown as Record<string, unknown>);

      const enKeys = enEntries.map(([k]) => k);
      const myKeys = myEntries.map(([k]) => k);
      expect(myKeys, `key parity mismatch in namespace "${ns}"`).toEqual(enKeys);

      const myMap = new Map(myEntries);
      for (const [key, enVal] of enEntries) {
        const myVal = myMap.get(key) ?? '';
        expect(enVal.trim().length, `empty en string at ${ns}:${key}`).toBeGreaterThan(0);
        expect(myVal.trim().length, `empty my string at ${ns}:${key}`).toBeGreaterThan(0);
        expect(extractPlaceholders(myVal), `placeholder mismatch at ${ns}:${key}`).toEqual(
          extractPlaceholders(enVal),
        );
      }
    }
  });

  it('stores all Myanmar catalog strings in canonical Unicode NFC with no Zawgyi', () => {
    for (const ns of NAMESPACES) {
      const myEntries = collectLeafEntries(RESOURCES.my[ns] as unknown as Record<string, unknown>);
      for (const [key, value] of myEntries) {
        expect(isLikelyZawgyi(value), `possible Zawgyi detected at my:${ns}:${key}: ${value}`).toBe(
          false,
        );
        expect(value, `non-NFC string at my:${ns}:${key}`).toBe(value.normalize('NFC'));
      }
    }
  });

  it('covers every required API error code in both locales', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const code of API_ERROR_CODES) {
        const text = translate(locale, `errors:${code}`);
        expect(text, `missing ${locale} translation for errors:${code}`).not.toBe(`errors:${code}`);
        expect(text.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('covers every shared validation enum and sync state in both locales', () => {
    const checks: Array<{ prefix: string; values: readonly string[] }> = [
      { prefix: 'sync:state', values: SYNC_STATES },
      { prefix: 'sync:conflictType', values: CONFLICT_TYPES },
      { prefix: 'sync:conflictDescription', values: CONFLICT_TYPES },
      { prefix: 'sync:conflictSeverity', values: CONFLICT_SEVERITIES },
      { prefix: 'sync:conflictStatus', values: CONFLICT_STATUSES },
      { prefix: 'sync:conflictResolution', values: CONFLICT_RESOLUTIONS },
      { prefix: 'sync:syncResultStatus', values: SYNC_RESULT_STATUSES },
      { prefix: 'sync:outboxStatus', values: OUTBOX_STATUSES },
      { prefix: 'sync:quarantineUploadStatus', values: QUARANTINE_UPLOAD_STATUSES },
      { prefix: 'sync:quarantineDecision', values: QUARANTINE_DECISIONS },
      { prefix: 'sync:verificationStatus', values: VERIFICATION_STATUSES },
      { prefix: 'sync:bootstrapState', values: BOOTSTRAP_STATES },
      { prefix: 'common:paymentMethod', values: PAYMENT_METHODS },
      { prefix: 'pos:salesHistory.returnStatus', values: SALE_RETURN_STATUSES },
      { prefix: 'inventory:movementType', values: INVENTORY_MOVEMENT_TYPES },
      { prefix: 'inventory:adjustmentReason', values: STOCK_ADJUSTMENT_REASON_CODES },
      { prefix: 'inventory:transfer.status', values: STOCK_TRANSFER_STATUSES },
      { prefix: 'parties:customerTxType', values: CUSTOMER_TRANSACTION_TYPES },
      { prefix: 'parties:supplierTxType', values: SUPPLIER_TRANSACTION_TYPES },
      { prefix: 'finance:purchaseStatus', values: PURCHASE_STATUSES },
      { prefix: 'finance:cashSessionStatus', values: CASH_SESSION_STATUSES },
      { prefix: 'finance:cashMovementType', values: CASH_MOVEMENT_TYPES },
      { prefix: 'settings:devices.status', values: DEVICE_STATUSES },
      { prefix: 'settings:devices.accessMode', values: DEVICE_ACCESS_MODES },
      { prefix: 'settings:staff.status', values: MEMBER_STATUSES },
      { prefix: 'settings:subscription.status', values: SUBSCRIPTION_STATUSES },
      { prefix: 'settings:subscription.paymentMethod', values: SUBSCRIPTION_PAYMENT_METHODS },
      { prefix: 'settings:subscription.paymentStatus', values: SUBSCRIPTION_PAYMENT_STATUSES },
    ];

    for (const locale of SUPPORTED_LOCALES) {
      for (const { prefix, values } of checks) {
        for (const value of values) {
          const key = `${prefix}.${value}`;
          const translated = translate(locale, key);
          expect(translated, `missing ${locale} key ${key}`).not.toBe(key);
          expect(translated.trim().length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('locale resolution and translation helpers', () => {
  it('resolves locale in member -> device -> organization -> my order', () => {
    expect(resolveLocale()).toBe('my');
    expect(resolveLocale({})).toBe('my');
    expect(resolveLocale({ organizationLocale: 'en' })).toBe('en');
    expect(resolveLocale({ organizationLocale: 'en', deviceLocale: 'my' })).toBe('my');
    expect(
      resolveLocale({ organizationLocale: 'my', deviceLocale: 'my', memberLocale: 'en-US' }),
    ).toBe('en');
    expect(resolveLocale({ memberLocale: 'fr-FR', deviceLocale: 'my-MM' })).toBe('my');
  });

  it('translates keys with interpolation and safe fallback', () => {
    expect(translate('en', 'pos:payment.completeSale')).toBe('Complete sale');
    expect(translate('my', 'pos:payment.completeSale')).toBe('အရောင်းအတည်ပြုမည်');
    expect(translate('en', 'actions.save')).toBe('Save');
    expect(translate('en', 'common:table.pageOf', { page: 2, total: 5 })).toBe('Page 2 of 5');
    expect(translate('my', 'common:table.pageOf', { page: 2, total: 5 })).toBe('စာမျက်နှာ 2 / 5');
    expect(translate('en', 'errors:DEVICE_REVOKED')).toContain('revoked');
    expect(translate('fr' as Locale, 'pos:payment.completeSale')).toBe('Complete sale');
    expect(translate('my', 'pos:nonexistent.key')).toBe('pos:nonexistent.key');
  });

  it('initializes an i18next instance with bundled catalogs and offline switching', async () => {
    const i18n = await initPosI18n(undefined, { lng: 'en' });
    expect(i18n.t('pos:payment.completeSale')).toBe('Complete sale');
    expect(i18n.t('errors:LAST_OWNER')).toContain('owner');
    await i18n.changeLanguage('my');
    expect(i18n.t('pos:payment.completeSale')).toBe('အရောင်းအတည်ပြုမည်');
    expect(i18n.t('sync:conflictType.NEGATIVE_STOCK')).toBe('ကုန်လက်ကျန် အနှုတ်ပြခြင်း');
  });
});

describe('number, money, date, and phone formatting', () => {
  it('converts between ASCII and Burmese digits', () => {
    expect(toBurmeseDigits('0123456789')).toBe('၀၁၂၃၄၅၆၇၈၉');
    expect(toBurmeseDigits(12500)).toBe('၁၂၅၀၀');
    expect(fromBurmeseDigits('၁၂,၅၀၀ ကျပ်')).toBe('12,500 ကျပ်');
    expect(fromBurmeseDigits(toBurmeseDigits('09-791234567'))).toBe('09-791234567');
  });

  it('formats money amounts per I18N_GUIDELINES §4', () => {
    expect(formatMoney(12500)).toBe('12,500 Ks');
    expect(formatMoney(12500, { locale: 'en' })).toBe('12,500 Ks');
    expect(formatMoney(12500, { locale: 'my' })).toBe('12,500 ကျပ်');
    expect(formatMoney(-500)).toBe('-500 Ks');
    expect(formatMoney(-500, { locale: 'my' })).toBe('-500 ကျပ်');
    expect(formatMoney(0, { locale: 'en' })).toBe('0 Ks');
    expect(formatMoney(-0, { locale: 'en' })).toBe('0 Ks');
    expect(formatMoney(12500, { locale: 'my', burmeseDigits: true })).toBe('၁၂,၅၀၀ ကျပ်');
    expect(formatMoney(12500, { showSymbol: false })).toBe('12,500');
    expect(formatMoney(1250, { currencyCode: 'USD', currencyExponent: 2 })).toBe('12.50 USD');
    expect(formatMoney(-505, { currencyCode: 'THB', currencyExponent: 2 })).toBe('-5.05 THB');
    expect(formatMoney(1000, { currencyCode: 'JPY', currencyExponent: 0 })).toBe('1,000 JPY');
  });

  it('parses money inputs in ASCII and Burmese digits without floating-point drift', () => {
    expect(parseMoneyInput('12,500')).toBe(12500);
    expect(parseMoneyInput('12,500 Ks')).toBe(12500);
    expect(parseMoneyInput('၁၂,၅၀၀ ကျပ်')).toBe(12500);
    expect(parseMoneyInput('-500')).toBe(-500);
    expect(parseMoneyInput('-500', { allowNegative: false })).toBeNull();
    expect(parseMoneyInput('12.50', { currencyExponent: 2 })).toBe(1250);
    expect(parseMoneyInput('12.5', { currencyExponent: 2 })).toBe(1250);
    expect(parseMoneyInput('19.99', { currencyExponent: 2 })).toBe(1999);
    expect(parseMoneyInput('12.5', { currencyExponent: 0 })).toBeNull();
    expect(parseMoneyInput('12.505', { currencyExponent: 2 })).toBeNull();
    expect(parseMoneyInput('')).toBeNull();
    expect(parseMoneyInput('abc')).toBeNull();
  });

  it('formats qtyMilli quantities cleanly', () => {
    expect(formatQuantity(1000, 'en')).toBe('1');
    expect(formatQuantity(1500, 'en')).toBe('1.5');
    expect(formatQuantity(2250, 'my')).toBe('2.25');
    expect(formatQuantity(125, 'en')).toBe('0.125');
    expect(formatQuantity(-500, 'en')).toBe('-0.5');
    expect(formatQuantity(1250000, 'en')).toBe('1,250');
    expect(formatQuantity(1500, 'my', { burmeseDigits: true })).toBe('၁.၅');
  });

  it('formats dates and date-times using branch timeZone and catalog month names', () => {
    // 2026-12-29T18:00:00Z is 2026-12-30 00:30 in Asia/Yangon (UTC+06:30)
    expect(formatDate('2026-12-29T18:00:00Z', 'en', 'Asia/Yangon')).toBe('30 Dec 2026');
    expect(formatDate('2026-12-29T18:00:00Z', 'my', 'Asia/Yangon')).toBe('30 ဒီဇင်ဘာ 2026');
    expect(formatDate('2026-12-29T18:00:00Z', 'en', 'UTC')).toBe('29 Dec 2026');
    expect(formatDate('2026-12-29', 'en')).toBe('29 Dec 2026');
    expect(formatDate('2026-12-29', 'my')).toBe('29 ဒီဇင်ဘာ 2026');
    expect(formatDate('2026-12-29', 'my', 'Asia/Yangon', { burmeseDigits: true })).toBe(
      '၂၉ ဒီဇင်ဘာ ၂၀၂၆',
    );
    expect(formatDateTime('2026-12-29T08:00:00Z', 'en', 'Asia/Yangon')).toBe('29 Dec 2026, 14:30');
    expect(formatDateTime('2026-12-29T08:00:00Z', 'my', 'Asia/Yangon')).toBe(
      '29 ဒီဇင်ဘာ 2026, 14:30',
    );
  });

  it('normalizes Myanmar mobile numbers to E.164', () => {
    expect(normalizeMyanmarPhone('09791234567')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('09-791-234-567')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('+959 791234567')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('959791234567')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('00959791234567')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('+9509791234567')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('၀၉-၇၉၁၂၃၄၅၆၇')).toBe('+959791234567');
    expect(normalizeMyanmarPhone('095123456')).toBe('+9595123456');
    expect(normalizeMyanmarPhone('01234567')).toBeNull();
    expect(normalizeMyanmarPhone('09123')).toBeNull();
    expect(normalizeMyanmarPhone('not-a-phone')).toBeNull();
  });
});

describe('Burmese text utilities', () => {
  it('distinguishes Zawgyi from valid Myanmar Unicode', () => {
    // Valid Unicode strings
    expect(isLikelyZawgyi('ကျပ်')).toBe(false);
    expect(isLikelyZawgyi('ကော်ဖီ')).toBe(false);
    expect(isLikelyZawgyi('မင်္ဂလာပါ')).toBe(false);
    expect(isLikelyZawgyi('မြန်မာ')).toBe(false);
    expect(isLikelyZawgyi('ပြေစာ')).toBe(false);
    expect(isLikelyZawgyi('ဈေးနှုန်း')).toBe(false);
    expect(isLikelyZawgyi('Hello World 123')).toBe(false);
    expect(isLikelyZawgyi('')).toBe(false);

    // Zawgyi encoded strings
    const zgKyat = '\u1000\u103A\u1015\u1039'; // က်ပ္
    const zgCoffee = '\u1031\u1000\u102C\u1039\u1016\u102E'; // ေကာ္ဖီ
    const zgMingalaba = '\u1019\u1002\u1064\u101C\u102C\u1015\u102B'; // မဂၤလာပါ
    const zgMyanmar = '\u107E\u1019\u1014\u1039\u1019\u102C'; // ျမန္မာ
    const zgReceipt = '\u1031\u103B\u1015\u1005\u102C'; // ေျပစာ
    const zgMoney = '\u1031\u1004\u103C'; // ေငြ
    const zgPrice = '\u1031\u1008\u1038\u1014\u1088\u1014\u1039\u1038'; // ေစ်းႏႈန္း

    expect(isLikelyZawgyi(zgKyat)).toBe(true);
    expect(isLikelyZawgyi(zgCoffee)).toBe(true);
    expect(isLikelyZawgyi(zgMingalaba)).toBe(true);
    expect(isLikelyZawgyi(zgMyanmar)).toBe(true);
    expect(isLikelyZawgyi(zgReceipt)).toBe(true);
    expect(isLikelyZawgyi(zgMoney)).toBe(true);
    expect(isLikelyZawgyi(zgPrice)).toBe(true);
  });

  it('converts common Zawgyi patterns into canonical Unicode NFC', () => {
    expect(zawgyiToUnicode('\u1000\u103A\u1015\u1039')).toBe('ကျပ်');
    expect(zawgyiToUnicode('\u1031\u1000\u102C\u1039\u1016\u102E')).toBe('ကော်ဖီ');
    expect(zawgyiToUnicode('\u1019\u1002\u1064\u101C\u102C\u1015\u102B')).toBe('မင်္ဂလာပါ');
    expect(zawgyiToUnicode('\u107E\u1019\u1014\u1039\u1019\u102C')).toBe('မြန်မာ');
    expect(zawgyiToUnicode('\u1031\u103B\u1015\u1005\u102C')).toBe('ပြေစာ');
    expect(zawgyiToUnicode('\u1031\u1004\u103C')).toBe('ငွေ');
    expect(zawgyiToUnicode('\u1031\u1008\u1038\u1014\u1088\u1014\u1039\u1038')).toBe('ဈေးနှုန်း');
  });

  it('normalizes search text so Zawgyi and Unicode queries match identically', () => {
    const unicodeProduct = normalizeSearchText('  Super Coffee ကော်ဖီ  ');
    const zawgyiQuery = normalizeSearchText('\u1031\u1000\u102C\u1039\u1016\u102E');
    expect(unicodeProduct).toBe('super coffee ကော်ဖီ');
    expect(zawgyiQuery).toBe('ကော်ဖီ');
    expect(unicodeProduct.includes(zawgyiQuery)).toBe(true);
  });

  it('compares Myanmar text using Myanmar collation', () => {
    const sorted = ['ဂ', 'က', 'ခ'].sort(compareMyanmar);
    expect(sorted).toEqual(['က', 'ခ', 'ဂ']);
  });
});
