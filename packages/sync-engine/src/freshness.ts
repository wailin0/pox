/**
 * Offline PIN lockout, freshness policy, clock rollback detection, and offline
 * entitlement checks (OFFLINE_ARCHITECTURE.md §5 & §8, SECURITY.md §2).
 */
import type { MetaKey, PosDatabase } from '@pos/local-db';
import { base64UrlToBytes } from './crypto.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Offline PIN lockout (5 failures -> 30s doubling to 15m, persisted)
// ---------------------------------------------------------------------------

export const PIN_LOCKOUT_THRESHOLD = 5;
export const PIN_LOCKOUT_BASE_DELAY_MS = 30_000;
export const PIN_LOCKOUT_MAX_DELAY_MS = 15 * 60 * 1000;

export interface PinLockoutState {
  readonly failedAttempts: number;
  readonly lockedUntil: string | null;
  readonly lastFailedAt: string | null;
}

export const INITIAL_PIN_LOCKOUT_STATE: PinLockoutState = Object.freeze({
  failedAttempts: 0,
  lockedUntil: null,
  lastFailedAt: null,
});

export interface PinLockoutStatus {
  readonly locked: boolean;
  readonly remainingMs: number;
  readonly failedAttempts: number;
  readonly lockedUntil: string | null;
}

/**
 * Computes lockout duration after `failedAttempts` consecutive PIN failures:
 * - < 5: 0 ms
 * - 5: 30 s, 6: 60 s, 7: 120 s, 8: 240 s, 9: 480 s, >= 10: 900 s (15 min)
 */
export function computePinLockoutDelayMs(failedAttempts: number): number {
  if (failedAttempts < PIN_LOCKOUT_THRESHOLD) {
    return 0;
  }
  const exponent = failedAttempts - PIN_LOCKOUT_THRESHOLD;
  return Math.min(PIN_LOCKOUT_MAX_DELAY_MS, PIN_LOCKOUT_BASE_DELAY_MS * Math.pow(2, exponent));
}

export function recordPinFailure(state: PinLockoutState, nowMs: number): PinLockoutState {
  const failedAttempts = state.failedAttempts + 1;
  const delayMs = computePinLockoutDelayMs(failedAttempts);
  const nowIso = new Date(nowMs).toISOString();
  return {
    failedAttempts,
    lockedUntil: delayMs > 0 ? new Date(nowMs + delayMs).toISOString() : null,
    lastFailedAt: nowIso,
  };
}

export function recordPinSuccess(): PinLockoutState {
  return { ...INITIAL_PIN_LOCKOUT_STATE };
}

export function getPinLockoutStatus(state: PinLockoutState, nowMs: number): PinLockoutStatus {
  if (!state.lockedUntil) {
    return {
      locked: false,
      remainingMs: 0,
      failedAttempts: state.failedAttempts,
      lockedUntil: null,
    };
  }
  const untilMs = Date.parse(state.lockedUntil);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
    return {
      locked: false,
      remainingMs: 0,
      failedAttempts: state.failedAttempts,
      lockedUntil: state.lockedUntil,
    };
  }
  return {
    locked: true,
    remainingMs: untilMs - nowMs,
    failedAttempts: state.failedAttempts,
    lockedUntil: state.lockedUntil,
  };
}

function pinLockoutMetaKey(scopeId?: string): MetaKey {
  return (scopeId ? `pinLockout:${scopeId}` : 'pinLockout') as MetaKey;
}

export async function loadPinLockoutState(
  db: PosDatabase,
  scopeId?: string,
): Promise<PinLockoutState> {
  const record = await db.meta.get(pinLockoutMetaKey(scopeId));
  if (!record || typeof record.value !== 'object' || record.value === null) {
    return { ...INITIAL_PIN_LOCKOUT_STATE };
  }
  const raw = record.value as Partial<PinLockoutState>;
  return {
    failedAttempts: typeof raw.failedAttempts === 'number' ? raw.failedAttempts : 0,
    lockedUntil: typeof raw.lockedUntil === 'string' ? raw.lockedUntil : null,
    lastFailedAt: typeof raw.lastFailedAt === 'string' ? raw.lastFailedAt : null,
  };
}

export async function savePinLockoutState(
  db: PosDatabase,
  state: PinLockoutState,
  scopeId?: string,
): Promise<void> {
  await db.meta.put({ key: pinLockoutMetaKey(scopeId), value: state });
}

// ---------------------------------------------------------------------------
// Clock rollback detection (>24h behind high-water mark)
// ---------------------------------------------------------------------------

export const CLOCK_ROLLBACK_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const HIGH_WATER_MARK_META_KEY = 'clockHighWaterMarkMs' as MetaKey;

export interface ClockRollbackResult {
  readonly rolledBack: boolean;
  readonly rollbackMs: number;
  readonly effectiveNowMs: number;
  readonly highWaterMarkMs: number;
}

export function detectClockRollback(
  deviceNowMs: number,
  previousHighWaterMarkMs: number | null,
): ClockRollbackResult {
  if (previousHighWaterMarkMs === null || !Number.isFinite(previousHighWaterMarkMs)) {
    return {
      rolledBack: false,
      rollbackMs: 0,
      effectiveNowMs: deviceNowMs,
      highWaterMarkMs: deviceNowMs,
    };
  }
  const rollbackMs = Math.max(0, previousHighWaterMarkMs - deviceNowMs);
  const rolledBack = rollbackMs > CLOCK_ROLLBACK_THRESHOLD_MS;
  const highWaterMarkMs = Math.max(previousHighWaterMarkMs, deviceNowMs);
  return {
    rolledBack,
    rollbackMs,
    effectiveNowMs: highWaterMarkMs,
    highWaterMarkMs,
  };
}

export async function loadClockHighWaterMarkMs(db: PosDatabase): Promise<number | null> {
  const record = await db.meta.get(HIGH_WATER_MARK_META_KEY);
  return typeof record?.value === 'number' && Number.isFinite(record.value) ? record.value : null;
}

export async function updateClockHighWaterMarkMs(
  db: PosDatabase,
  deviceNowMs: number,
): Promise<ClockRollbackResult> {
  const prev = await loadClockHighWaterMarkMs(db);
  const result = detectClockRollback(deviceNowMs, prev);
  if (prev === null || result.highWaterMarkMs > prev) {
    await db.meta.put({ key: HIGH_WATER_MARK_META_KEY, value: result.highWaterMarkMs });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Freshness policy (14d warn / 30d restrict privileged actions; never blocks selling)
// ---------------------------------------------------------------------------

export const DEFAULT_OFFLINE_WARN_DAYS = 14;
export const DEFAULT_OFFLINE_RESTRICT_DAYS = 30;

export type FreshnessLevel = 'OK' | 'WARN' | 'RESTRICT_PRIVILEGED';

export type PrivilegedOfflineAction =
  'SALE_RETURN' | 'PRICE_CHANGE' | 'STOCK_ADJUSTMENT' | 'OVER_LIMIT_DISCOUNT';

export interface FreshnessEvaluationInput {
  readonly lastSuccessfulSyncAt: string | number | null;
  readonly nowMs: number;
  readonly highWaterMarkMs?: number | null;
  readonly warnDays?: number;
  readonly restrictDays?: number;
}

export interface FreshnessStatus {
  readonly level: FreshnessLevel;
  readonly daysSinceLastSync: number;
  readonly warnDays: number;
  readonly restrictDays: number;
  /** Selling, receiving payment, and closing cash are NEVER blocked (OFFLINE_ARCHITECTURE.md §5). */
  readonly sellingAllowed: true;
  readonly privilegedActionsAllowed: boolean;
  readonly effectiveNowMs: number;
  readonly clockRolledBack: boolean;
}

export function evaluateFreshness(input: FreshnessEvaluationInput): FreshnessStatus {
  const warnDays = input.warnDays ?? DEFAULT_OFFLINE_WARN_DAYS;
  const restrictDays = Math.max(warnDays, input.restrictDays ?? DEFAULT_OFFLINE_RESTRICT_DAYS);
  const clock = detectClockRollback(input.nowMs, input.highWaterMarkMs ?? null);

  if (input.lastSuccessfulSyncAt === null) {
    return {
      level: 'OK',
      daysSinceLastSync: 0,
      warnDays,
      restrictDays,
      sellingAllowed: true,
      privilegedActionsAllowed: true,
      effectiveNowMs: clock.effectiveNowMs,
      clockRolledBack: clock.rolledBack,
    };
  }

  const lastSyncMs =
    typeof input.lastSuccessfulSyncAt === 'number'
      ? input.lastSuccessfulSyncAt
      : Date.parse(input.lastSuccessfulSyncAt);

  if (!Number.isFinite(lastSyncMs)) {
    return {
      level: 'OK',
      daysSinceLastSync: 0,
      warnDays,
      restrictDays,
      sellingAllowed: true,
      privilegedActionsAllowed: true,
      effectiveNowMs: clock.effectiveNowMs,
      clockRolledBack: clock.rolledBack,
    };
  }

  const elapsedMs = Math.max(0, clock.effectiveNowMs - lastSyncMs);
  const daysSinceLastSync = elapsedMs / MS_PER_DAY;

  let level: FreshnessLevel = 'OK';
  if (daysSinceLastSync >= restrictDays) {
    level = 'RESTRICT_PRIVILEGED';
  } else if (daysSinceLastSync >= warnDays) {
    level = 'WARN';
  }

  return {
    level,
    daysSinceLastSync,
    warnDays,
    restrictDays,
    sellingAllowed: true,
    privilegedActionsAllowed: level !== 'RESTRICT_PRIVILEGED',
    effectiveNowMs: clock.effectiveNowMs,
    clockRolledBack: clock.rolledBack,
  };
}

// ---------------------------------------------------------------------------
// Offline entitlement status check (`validUntil`)
// ---------------------------------------------------------------------------

export type EntitlementValue = number | boolean | null;

export interface OfflineEntitlementStatus {
  readonly present: boolean;
  readonly expired: boolean;
  readonly plan: string | null;
  readonly entitlements: Readonly<Record<string, EntitlementValue>>;
  readonly validUntil: string | null;
  /** Expired entitlements never block selling (OFFLINE_ARCHITECTURE.md §8). */
  readonly sellingAllowed: true;
  readonly premiumAdditionsPaused: boolean;
}

const textDecoder = new TextDecoder();

function parseEntitlementClaims(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length === 3 && parts[1]) {
      const json = textDecoder.decode(base64UrlToBytes(parts[1]));
      const parsed = JSON.parse(json) as unknown;
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null;
    }
    const parsed = JSON.parse(token) as unknown;
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function evaluateOfflineEntitlement(
  entitlementToken: string | null,
  effectiveNowMs: number,
): OfflineEntitlementStatus {
  if (!entitlementToken) {
    return {
      present: false,
      expired: false,
      plan: null,
      entitlements: {},
      validUntil: null,
      sellingAllowed: true,
      premiumAdditionsPaused: false,
    };
  }

  const claims = parseEntitlementClaims(entitlementToken);
  if (!claims) {
    return {
      present: false,
      expired: false,
      plan: null,
      entitlements: {},
      validUntil: null,
      sellingAllowed: true,
      premiumAdditionsPaused: false,
    };
  }

  let validUntilMs: number | null = null;
  if (typeof claims.validUntil === 'string') {
    const parsed = Date.parse(claims.validUntil);
    if (Number.isFinite(parsed)) validUntilMs = parsed;
  } else if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) {
    validUntilMs = claims.exp * 1000;
  }

  const entitlements: Record<string, EntitlementValue> = {};
  if (
    typeof claims.entitlements === 'object' &&
    claims.entitlements !== null &&
    !Array.isArray(claims.entitlements)
  ) {
    for (const [k, v] of Object.entries(claims.entitlements as Record<string, unknown>)) {
      if (v === null || typeof v === 'number' || typeof v === 'boolean') {
        entitlements[k] = v;
      }
    }
  }

  const expired = validUntilMs !== null && effectiveNowMs > validUntilMs;
  return {
    present: true,
    expired,
    plan: typeof claims.plan === 'string' ? claims.plan : null,
    entitlements,
    validUntil: validUntilMs !== null ? new Date(validUntilMs).toISOString() : null,
    sellingAllowed: true,
    premiumAdditionsPaused: expired,
  };
}
