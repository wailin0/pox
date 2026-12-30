import { API_ERROR_CODES, translate, type Locale, type TranslationParams } from '@pos/i18n';

const ADMIN_STRINGS = {
  en: {
    brandSubtitle: 'Platform Operator Console',
    navAriaLabel: 'Admin navigation',
    languageSwitcherLabel: 'Switch language',
    login: {
      subtitle: 'Sign in with your operator account and 6-digit authenticator code.',
      emailLabel: 'Operator email',
      emailPlaceholder: 'operator@example.com',
      passwordLabel: 'Password',
      totpLabel: '6-digit TOTP code',
      totpPlaceholder: '000000',
      totpHint: 'Enter the 6-digit code from your authenticator app.',
      totpInvalid: 'Enter a valid 6-digit authenticator code.',
      submit: 'Sign in to console',
      memoryNotice: 'Operator sessions are kept in memory only and clear on reload.',
      sessionExpired: 'Your operator session expired. Please sign in again.',
      requestIdLabel: 'Reference: {{id}}',
    },
    payments: {
      title: 'Manual Payment Queue',
      subtitle: 'Verify transfers in the actual bank or wallet account before approving.',
      filterAriaLabel: 'Filter payments by status',
      filterAll: 'All',
      colOrganization: 'Organization',
      colPlan: 'Plan',
      colMonths: 'Months',
      colMethod: 'Method',
      colAmount: 'Submitted / Expected',
      colReference: 'Transaction Ref',
      colSubmittedAt: 'Submitted',
      colStatus: 'Status',
      monthsValue: '{{count}} mo',
      expectedLabel: 'Expected: {{amount}}',
      mismatchBadge: 'Amount mismatch',
      reviewButton: 'Review',
      emptyTitle: 'No payments in this queue',
      emptyDescription: 'There are no manual subscription payments matching the selected status.',
      modalTitle: 'Review Subscription Payment',
      modalDescription: 'Confirm the bank or wallet transfer independently before taking action.',
      detailOrg: 'Organization',
      detailPlan: 'Plan & duration',
      detailMethod: 'Payment method',
      detailSubmittedAmount: 'Submitted amount',
      detailExpectedAmount: 'Expected amount',
      detailReference: 'Transaction reference',
      detailSubmittedAt: 'Submitted at',
      detailStatus: 'Status',
      detailReviewedAt: 'Reviewed at',
      detailRejectReason: 'Rejection reason',
      mismatchWarningTitle: 'Submitted amount differs from expected price',
      mismatchWarningBody:
        'Check the actual received funds carefully before approving or rejecting this payment.',
      proofKeyLabel: 'Payment proof object key',
      verificationWarningTitle: 'Verify funds in the actual receiving account',
      verificationWarningBody:
        'Screenshots can be forged. Always confirm the transaction reference and exact amount inside the live KBZPay, WavePay, or bank account before approving.',
      verificationChecklist: 'I verified the funds in the actual bank/wallet account',
      rejectSectionTitle: 'Reject payment',
      rejectReasonLabel: 'Rejection reason',
      rejectReasonPlaceholder:
        'Explain why this payment is rejected (e.g. funds not found or wrong amount)…',
      rejectReasonRequired: 'Enter a rejection reason before rejecting.',
      approveSuccess: 'Payment approved and subscription activated.',
      rejectSuccess: 'Payment rejected.',
      tableCaption: 'Submitted manual subscription payments',
      countSummary: '{{count}} payments',
    },
    organizations: {
      title: 'Tenant Organizations',
      subtitle: 'Inspect active plans, subscription states, and renewal dates.',
      searchLabel: 'Search organizations',
      searchPlaceholder: 'Search by organization name, plan, status, or currency…',
      colName: 'Organization',
      colPlan: 'Plan',
      colSubscriptionStatus: 'Subscription status',
      colPeriodEnd: 'Period end',
      colCurrency: 'Currency',
      colCreatedAt: 'Created',
      emptyTitle: 'No organizations found',
      emptyDescription: 'No tenant organizations match your current search.',
      noPeriodEnd: '—',
      tableCaption: 'Tenant organizations directory',
      countSummary: '{{shown}} of {{total}} organizations',
    },
  },
  my: {
    brandSubtitle: 'ပလက်ဖောင်း စီမံခန့်ခွဲမှု ကွန်ဆိုးလ်',
    navAriaLabel: 'စီမံခန့်ခွဲမှု မီနူး',
    languageSwitcherLabel: 'ဘာသာစကား ပြောင်းရန်',
    login: {
      subtitle: 'စီမံခန့်ခွဲသူ အကောင့်နှင့် ဂဏန်း ၆ လုံး TOTP ကုဒ်ဖြင့် ဝင်ရောက်ပါ။',
      emailLabel: 'စီမံခန့်ခွဲသူ အီးမေးလ်',
      emailPlaceholder: 'operator@example.com',
      passwordLabel: 'စကားဝှက်',
      totpLabel: 'ဂဏန်း ၆ လုံး TOTP ကုဒ်',
      totpPlaceholder: '000000',
      totpHint: 'Authenticator အက်ပ်မှ ဂဏန်း ၆ လုံးကုဒ်ကို ရိုက်ထည့်ပါ။',
      totpInvalid: 'မှန်ကန်သော ဂဏန်း ၆ လုံး TOTP ကုဒ်ကို ထည့်သွင်းပါ။',
      submit: 'ကွန်ဆိုးလ်သို့ ဝင်ရောက်မည်',
      memoryNotice: 'ဝင်ရောက်မှုတိုကင်ကို မမ်မိုရီထဲတွင်သာ သိမ်းဆည်းပြီး စာမျက်နှာပြန်ဖွင့်ပါက ပျောက်သွားပါမည်။',
      sessionExpired: 'ဝင်ရောက်မှု သက်တမ်းကုန်ဆုံးသွားပါပြီ။ ထပ်မံဝင်ရောက်ပါ။',
      requestIdLabel: 'အမှတ်စဉ်: {{id}}',
    },
    payments: {
      title: 'ငွေလွှဲပြေစာ စစ်ဆေးမှုစာရင်း',
      subtitle: 'အတည်မပြုမီ ဘဏ် သို့မဟုတ် ဝေါလက်အကောင့်အတွင်း ငွေဝင်ရောက်မှုကို ဦးစွာစစ်ဆေးပါ။',
      filterAriaLabel: 'အခြေအနေအလိုက် ငွေပေးချေမှု စစ်ထုတ်ရန်',
      filterAll: 'အားလုံး',
      colOrganization: 'လုပ်ငန်းအမည်',
      colPlan: 'အစီအစဉ်',
      colMonths: 'လအရေအတွက်',
      colMethod: 'ငွေပေးချေနည်း',
      colAmount: 'တင်သွင်းငွေ / ကျသင့်ငွေ',
      colReference: 'ငွေလွှဲအမှတ်စဉ်',
      colSubmittedAt: 'တင်သွင်းချိန်',
      colStatus: 'အခြေအနေ',
      monthsValue: '{{count}} လ',
      expectedLabel: 'ကျသင့်ငွေ: {{amount}}',
      mismatchBadge: 'ငွေပမာဏ မကိုက်ညီပါ',
      reviewButton: 'စစ်ဆေးမည်',
      emptyTitle: 'စစ်ဆေးရန် ငွေပေးချေမှု မရှိပါ',
      emptyDescription: 'ရွေးချယ်ထားသော အခြေအနေနှင့် ကိုက်ညီသော ငွေလွှဲမှတ်တမ်း မရှိသေးပါ။',
      modalTitle: 'စာရင်းသွင်းငွေပေးချေမှု စစ်ဆေးခြင်း',
      modalDescription: 'လုပ်ဆောင်ချက်မပြုမီ ဘဏ် သို့မဟုတ် ဝေါလက်အကောင့်ထဲတွင် သီးခြားစစ်ဆေးအတည်ပြုပါ။',
      detailOrg: 'လုပ်ငန်းအမည်',
      detailPlan: 'အစီအစဉ်နှင့် ကာလ',
      detailMethod: 'ငွေပေးချေနည်း',
      detailSubmittedAmount: 'တင်သွင်းငွေပမာဏ',
      detailExpectedAmount: 'ကျသင့်ငွေပမာဏ',
      detailReference: 'ငွေလွှဲအမှတ်စဉ်',
      detailSubmittedAt: 'တင်သွင်းချိန်',
      detailStatus: 'အခြေအနေ',
      detailReviewedAt: 'စစ်ဆေးချိန်',
      detailRejectReason: 'ငြင်းပယ်ရသည့် အကြောင်းရင်း',
      mismatchWarningTitle: 'တင်သွင်းငွေနှင့် ကျသင့်ငွေ မကိုက်ညီပါ',
      mismatchWarningBody: 'အတည်ပြုခြင်း သို့မဟုတ် ငြင်းပယ်ခြင်းမပြုမီ အမှန်တကယ်လက်ခံရရှိသော ငွေပမာဏကို သေချာစစ်ဆေးပါ။',
      proofKeyLabel: 'ငွေလွှဲပြေစာ ဖိုင်ကီး',
      verificationWarningTitle: 'အမှန်တကယ် လက်ခံအကောင့်တွင် ငွေစစ်ဆေးပါ',
      verificationWarningBody:
        'ဓာတ်ပုံအထောက်အထားများကို ပြုပြင်နိုင်ပါသည်။ အတည်မပြုမီ KBZPay၊ WavePay သို့မဟုတ် ဘဏ်အကောင့်အတွင်း ငွေလွှဲအမှတ်စဉ်နှင့် ပမာဏအတိအကျကို အမြဲစစ်ဆေးပါ။',
      verificationChecklist: 'ဘဏ် သို့မဟုတ် ဝေါလက်အကောင့်အတွင်း ငွေအမှန်ဝင်ရောက်ကြောင်း စစ်ဆေးပြီးပါပြီ',
      rejectSectionTitle: 'ငွေပေးချေမှု ငြင်းပယ်ရန်',
      rejectReasonLabel: 'ငြင်းပယ်ရသည့် အကြောင်းရင်း',
      rejectReasonPlaceholder:
        'ငြင်းပယ်ရသည့် အကြောင်းရင်းကို ရေးသားပါ (ဥပမာ- ငွေမဝင်သေးပါ သို့မဟုတ် ပမာဏမှားယွင်းနေပါသည်)…',
      rejectReasonRequired: 'ငြင်းပယ်ရန် အကြောင်းရင်း ထည့်သွင်းပါ။',
      approveSuccess: 'ငွေပေးချေမှုကို အတည်ပြုပြီး စာရင်းသွင်းမှုကို ဖွင့်လှစ်ပြီးပါပြီ။',
      rejectSuccess: 'ငွေပေးချေမှုကို ငြင်းပယ်ပြီးပါပြီ။',
      tableCaption: 'တင်သွင်းထားသော စာရင်းသွင်းငွေပေးချေမှုများ',
      countSummary: 'ငွေပေးချေမှု {{count}} ခု',
    },
    organizations: {
      title: 'လုပ်ငန်းအဖွဲ့အစည်းများ',
      subtitle: 'လက်ရှိအစီအစဉ်များ၊ စာရင်းသွင်းမှုအခြေအနေနှင့် သက်တမ်းကုန်ဆုံးရက်များကို ကြည့်ရှုပါ။',
      searchLabel: 'လုပ်ငန်းရှာဖွေရန်',
      searchPlaceholder: 'လုပ်ငန်းအမည်၊ အစီအစဉ်၊ အခြေအနေ သို့မဟုတ် ငွေကြေးဖြင့် ရှာပါ…',
      colName: 'လုပ်ငန်းအမည်',
      colPlan: 'အစီအစဉ်',
      colSubscriptionStatus: 'စာရင်းသွင်းမှုအခြေအနေ',
      colPeriodEnd: 'သက်တမ်းကုန်ဆုံးရက်',
      colCurrency: 'ငွေကြေး',
      colCreatedAt: 'ဖန်တီးရက်',
      emptyTitle: 'လုပ်ငန်းအဖွဲ့အစည်း မတွေ့ပါ',
      emptyDescription: 'သင့်ရှာဖွေမှုနှင့် ကိုက်ညီသော လုပ်ငန်းအဖွဲ့အစည်း မရှိပါ။',
      noPeriodEnd: '—',
      tableCaption: 'လုပ်ငန်းအဖွဲ့အစည်းများ စာရင်း',
      countSummary: 'စုစုပေါင်း {{total}} ခုအနက် {{shown}} ခု',
    },
  },
} as const;

type AdminCatalog = typeof ADMIN_STRINGS.en;

type NestedKeyOf<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${NestedKeyOf<T[K]>}`;
}[keyof T & string];

export type AdminTextKey = NestedKeyOf<AdminCatalog>;

const EXTRA_ERROR_CODES = new Set<string>([
  'UNKNOWN_ERROR',
  'NETWORK_ERROR',
  'OFFLINE_ACTION_UNAVAILABLE',
  'REQUEST_TIMEOUT',
  'STORAGE_QUOTA_EXCEEDED',
  'INVALID_BACKUP_FILE',
]);

const KNOWN_ERROR_CODES = new Set<string>([...API_ERROR_CODES, ...EXTRA_ERROR_CODES]);

function lookupNested(root: unknown, segments: readonly string[]): string | null {
  let cursor: unknown = root;
  for (const segment of segments) {
    if (typeof cursor !== 'object' || cursor === null || !(segment in cursor)) {
      return null;
    }
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === 'string' ? cursor : null;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (match, token: string) => {
    const value = params[token];
    if (value === undefined || value === null) {
      return match;
    }
    return String(value);
  });
}

export function adminText(locale: Locale, key: AdminTextKey, params?: TranslationParams): string {
  const segments = key.split('.');
  const resolved =
    lookupNested(ADMIN_STRINGS[locale], segments) ??
    lookupNested(ADMIN_STRINGS.en, segments) ??
    key;
  return interpolate(resolved, params);
}

export function sharedText(locale: Locale, key: string, params?: TranslationParams): string {
  return translate(locale, key, params);
}

export function translateApiError(locale: Locale, code: string): string {
  const normalized = KNOWN_ERROR_CODES.has(code) ? code : 'UNKNOWN_ERROR';
  return translate(locale, `errors:${normalized}`);
}
