import i18next, { type InitOptions, type Module, type i18n } from 'i18next';

import enCommon from './locales/en/common.json' with { type: 'json' };
import enErrors from './locales/en/errors.json' with { type: 'json' };
import enFinance from './locales/en/finance.json' with { type: 'json' };
import enInventory from './locales/en/inventory.json' with { type: 'json' };
import enParties from './locales/en/parties.json' with { type: 'json' };
import enPos from './locales/en/pos.json' with { type: 'json' };
import enProducts from './locales/en/products.json' with { type: 'json' };
import enReports from './locales/en/reports.json' with { type: 'json' };
import enSettings from './locales/en/settings.json' with { type: 'json' };
import enSync from './locales/en/sync.json' with { type: 'json' };

import myCommon from './locales/my/common.json' with { type: 'json' };
import myErrors from './locales/my/errors.json' with { type: 'json' };
import myFinance from './locales/my/finance.json' with { type: 'json' };
import myInventory from './locales/my/inventory.json' with { type: 'json' };
import myParties from './locales/my/parties.json' with { type: 'json' };
import myPos from './locales/my/pos.json' with { type: 'json' };
import myProducts from './locales/my/products.json' with { type: 'json' };
import myReports from './locales/my/reports.json' with { type: 'json' };
import mySettings from './locales/my/settings.json' with { type: 'json' };
import mySync from './locales/my/sync.json' with { type: 'json' };

export const SUPPORTED_LOCALES = ['en', 'my'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'my';
export const FALLBACK_LOCALE: Locale = 'en';

export const NAMESPACES = [
  'common',
  'pos',
  'products',
  'inventory',
  'parties',
  'finance',
  'reports',
  'sync',
  'settings',
  'errors',
] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const SYNC_STATES = [
  'ACCESS_REMOVED',
  'AUTH_REQUIRED',
  'SYNC_FAILED',
  'CONFLICT_DETECTED',
  'OFFLINE',
  'SYNCING',
  'PENDING_CHANGES',
  'SYNCED',
  'ONLINE',
] as const;
export type SyncState = (typeof SYNC_STATES)[number];

export const API_ERROR_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'RATE_LIMITED',
  'INTERNAL',
  'ACCOUNT_EXISTS',
  'INVALID_CREDENTIALS',
  'LOCKED',
  'REFRESH_REUSED',
  'TOKEN_EXPIRED',
  'INVITATION_EXPIRED',
  'BAD_SIGNATURE',
  'DEVICE_REVOKED',
  'VERSION_CONFLICT',
  'BRANCH_CODE_TAKEN',
  'LIMIT_REACHED',
  'BRANCH_HAS_ACTIVE_DEVICES',
  'ALREADY_MEMBER',
  'LAST_OWNER',
  'NAME_TAKEN',
  'SYSTEM_ROLE',
  'ROLE_IN_USE',
  'UNKNOWN_SETTING',
  'DEVICE_LIMIT_REACHED',
  'INSTALLATION_CONFLICT',
  'DEVICE_ALREADY_REPLACED',
  'INVALID_STATE',
  'QUARANTINE_PENDING',
  'LAST_VARIANT',
  'IMAGE_LIMIT',
  'UPLOAD_INVALID',
  'CATEGORY_CYCLE',
  'BALANCE_NOT_ZERO',
  'BATCH_TOO_LARGE',
  'CURSOR_EXPIRED',
  'UPGRADE_REQUIRED',
  'BOOTSTRAP_EXPIRED',
  'COUNT_MISMATCH',
  'DEVICE_ACTIVE',
  'QUARANTINE_FULL',
  'ALREADY_RESOLVED',
  'ALREADY_REVIEWED',
  'DEPENDENCY_PENDING',
  'PULL_PAUSED',
  'ALREADY_ON_PLAN',
  'PAYMENT_REQUIRED',
  'DUPLICATE_REFERENCE',
  'IDEMPOTENCY_KEY_REUSED',
  'DEVICE_SEQUENCE_CONFLICT',
  'OPERATION_DISCARDED',
  'POISON_OPERATION',
  'CONFLICT',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const RESOURCES = {
  en: {
    common: enCommon,
    pos: enPos,
    products: enProducts,
    inventory: enInventory,
    parties: enParties,
    finance: enFinance,
    reports: enReports,
    sync: enSync,
    settings: enSettings,
    errors: enErrors,
  },
  my: {
    common: myCommon,
    pos: myPos,
    products: myProducts,
    inventory: myInventory,
    parties: myParties,
    finance: myFinance,
    reports: myReports,
    sync: mySync,
    settings: mySettings,
    errors: myErrors,
  },
} as const;

export type LocaleResources = typeof RESOURCES;
export type TranslationParams = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

export interface LocalePreferences {
  memberLocale?: string | null | undefined;
  deviceLocale?: string | null | undefined;
  organizationLocale?: string | null | undefined;
}

export interface PosI18nOptions {
  lng?: Locale | undefined;
  fallbackLng?: Locale | undefined;
  defaultNS?: Namespace | undefined;
  debug?: boolean | undefined;
  useReact?: boolean | undefined;
  plugins?: readonly Module[] | undefined;
}

export function isSupportedLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'my';
}

function normalizeLocaleTag(value: string | null | undefined): Locale | null {
  if (!value) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'en' || normalized.startsWith('en-')) {
    return 'en';
  }
  if (normalized === 'my' || normalized.startsWith('my-')) {
    return 'my';
  }
  return null;
}

/**
 * Resolves the active locale following I18N_GUIDELINES §2:
 * member preference -> device preference -> organization default -> `my`.
 */
export function resolveLocale(prefs?: LocalePreferences): Locale {
  if (!prefs) {
    return DEFAULT_LOCALE;
  }
  return (
    normalizeLocaleTag(prefs.memberLocale) ??
    normalizeLocaleTag(prefs.deviceLocale) ??
    normalizeLocaleTag(prefs.organizationLocale) ??
    DEFAULT_LOCALE
  );
}

function lookupPath(root: unknown, pathSegments: readonly string[]): string | null {
  let current: unknown = root;
  for (const segment of pathSegments) {
    if (typeof current !== 'object' || current === null || !(segment in current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return typeof current === 'string' ? current : null;
}

function resolveFromNamespace(
  locale: Locale,
  namespace: Namespace,
  path: string,
  params?: TranslationParams,
): string | null {
  const catalog = RESOURCES[locale][namespace];
  const segments = path.split('.');

  if (typeof params?.count === 'number') {
    const pluralSuffix = params.count === 1 ? '_one' : '_other';
    const lastSegment = segments[segments.length - 1];
    if (lastSegment !== undefined) {
      const pluralSegments = [...segments.slice(0, -1), `${lastSegment}${pluralSuffix}`];
      const pluralMatch = lookupPath(catalog, pluralSegments);
      if (pluralMatch !== null) {
        return pluralMatch;
      }
    }
  }

  return lookupPath(catalog, segments);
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

function isNamespace(value: string): value is Namespace {
  return (NAMESPACES as readonly string[]).includes(value);
}

/**
 * Lightweight translator that resolves bundled catalogs directly without
 * requiring an initialized i18next instance. Falls back to `en` when a key is
 * missing in the target locale.
 */
export function translate(locale: Locale, key: string, params?: TranslationParams): string {
  const colonIdx = key.indexOf(':');
  let namespace: Namespace = 'common';
  let path = key;

  if (colonIdx !== -1) {
    const candidateNs = key.slice(0, colonIdx);
    if (isNamespace(candidateNs)) {
      namespace = candidateNs;
      path = key.slice(colonIdx + 1);
    }
  }

  const targetLocale = isSupportedLocale(locale) ? locale : FALLBACK_LOCALE;
  const resolved =
    resolveFromNamespace(targetLocale, namespace, path, params) ??
    (targetLocale !== FALLBACK_LOCALE
      ? resolveFromNamespace(FALLBACK_LOCALE, namespace, path, params)
      : null);

  if (resolved === null) {
    return key;
  }

  return interpolate(resolved, params);
}

/**
 * Builds standard i18next InitOptions backed by the bundled POS catalogs.
 */
export function getPosI18nInitOptions(options?: PosI18nOptions): InitOptions {
  return {
    resources: RESOURCES,
    lng: options?.lng ?? DEFAULT_LOCALE,
    fallbackLng: options?.fallbackLng ?? FALLBACK_LOCALE,
    supportedLngs: [...SUPPORTED_LOCALES],
    ns: [...NAMESPACES],
    defaultNS: options?.defaultNS ?? 'common',
    debug: options?.debug ?? false,
    interpolation: {
      escapeValue: false,
    },
    returnNull: false,
    returnEmptyString: false,
  };
}

/**
 * Initializes an i18next instance (or creates a new isolated instance) with the
 * bundled POS catalogs. Pass `useReact: true` in browser/React apps to attach
 * `react-i18next`.
 */
export async function initPosI18n(instance?: i18n, options?: PosI18nOptions): Promise<i18n> {
  const target = instance ?? i18next.createInstance();

  if (options?.useReact) {
    const { initReactI18next } = await import('react-i18next');
    target.use(initReactI18next);
  }

  if (options?.plugins) {
    for (const plugin of options.plugins) {
      target.use(plugin);
    }
  }

  await target.init(getPosI18nInitOptions(options));
  return target;
}
