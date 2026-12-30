import { Prisma } from '@prisma/client';
import type { ConflictType } from '@pos/validation';
import type { ChangeEntry } from '../change/change-recorder.service.js';

export type SyncResultStatus =
  | 'APPLIED'
  | 'APPLIED_WITH_CONFLICT'
  | 'DUPLICATE'
  | 'BLOCKED'
  | 'RETRY'
  | 'NOT_PROCESSED'
  | 'REJECTED';

export type ConflictSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface PendingConflict {
  readonly type: ConflictType;
  readonly severity: ConflictSeverity;
  readonly entityType: string;
  readonly entityId: string;
  readonly branchId?: string | null;
  readonly details: Record<string, unknown>;
}

export interface ConflictSummary {
  readonly id: string;
  readonly type: ConflictType;
  readonly severity: ConflictSeverity;
  readonly entityType: string;
  readonly entityId: string;
  readonly details: Record<string, unknown>;
}

export interface SyncOpResult {
  readonly opId: string;
  readonly status: SyncResultStatus;
  readonly serverSeq?: number;
  readonly code?: string;
  readonly message?: string;
  readonly conflicts?: readonly ConflictSummary[];
  readonly record?: Record<string, unknown>;
}

export interface HandlerOutcome {
  readonly kind: 'APPLIED' | 'BLOCKED' | 'REJECTED';
  readonly code?: string;
  readonly message?: string;
  readonly record?: Record<string, unknown>;
  readonly changes: ChangeEntry[];
  readonly conflicts: PendingConflict[];
}

export interface SyncOpContext {
  readonly tx: Prisma.TransactionClient;
  readonly organizationId: string;
  readonly branchId: string;
  readonly deviceId: string;
  readonly opId: string;
  readonly deviceSeq: number;
  readonly actorMemberId: string;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly businessDate: Date;
  readonly seq: bigint;
}

export function milliToDecimal(milli: number): Prisma.Decimal {
  const neg = milli < 0;
  const abs = Math.abs(milli);
  const whole = Math.floor(abs / 1000);
  const frac = String(abs % 1000).padStart(3, '0');
  return new Prisma.Decimal(`${neg ? '-' : ''}${whole}.${frac}`);
}

export function decimalToMilli(value: Prisma.Decimal | string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const str = typeof value === 'object' ? value.toString() : String(value);
  const neg = str.startsWith('-');
  const clean = neg ? str.slice(1) : str;
  const [wholePart = '0', fracPart = ''] = clean.split('.');
  const padded = fracPart.padEnd(3, '0').slice(0, 3);
  const num = Number(wholePart) * 1000 + Number(padded);
  return neg ? -num : num;
}

export function e4ToDecimal(e4: number): Prisma.Decimal {
  const neg = e4 < 0;
  const abs = Math.abs(e4);
  const whole = Math.floor(abs / 10_000);
  const frac = String(abs % 10_000).padStart(4, '0');
  return new Prisma.Decimal(`${neg ? '-' : ''}${whole}.${frac}`);
}

export function decimalToE4(
  value: Prisma.Decimal | string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const str = typeof value === 'object' ? value.toString() : String(value);
  const neg = str.startsWith('-');
  const clean = neg ? str.slice(1) : str;
  const [wholePart = '0', fracPart = ''] = clean.split('.');
  const padded = fracPart.padEnd(4, '0').slice(0, 4);
  const num = Number(wholePart) * 10_000 + Number(padded);
  return neg ? -num : num;
}

export function parseBusinessDate(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

export function formatBusinessDate(date: Date, timeZone = 'Asia/Yangon'): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function isoDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function applied(
  changes: ChangeEntry[],
  conflicts: PendingConflict[] = [],
  record?: Record<string, unknown>,
): HandlerOutcome {
  return {
    kind: 'APPLIED',
    changes,
    conflicts,
    ...(record !== undefined ? { record } : {}),
  };
}

export function blocked(message: string): HandlerOutcome {
  return { kind: 'BLOCKED', code: 'BLOCKED', message, changes: [], conflicts: [] };
}

export function rejected(code: string, message: string): HandlerOutcome {
  return { kind: 'REJECTED', code, message, changes: [], conflicts: [] };
}

export function bigIntToNumber(v: bigint | null | undefined): number {
  return v === null || v === undefined ? 0 : Number(v);
}

export function bigIntToNullableNumber(v: bigint | null | undefined): number | null {
  return v === null || v === undefined ? null : Number(v);
}
