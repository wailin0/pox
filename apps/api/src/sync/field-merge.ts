import { canonicalJson } from '../common/crypto.js';
import type { PendingConflict } from './sync.types.js';

export interface FieldMergeOptions {
  readonly entityType: string;
  readonly entityId: string;
  readonly branchId?: string | null;
  readonly current: Record<string, unknown>;
  readonly base: Record<string, unknown>;
  readonly changes: Record<string, unknown>;
  /** Fields where a clash appends both values instead of keeping server only (e.g. customer/supplier note). */
  readonly appendOnClash?: readonly string[];
  /** Fields whose change is disallowed by policy or permissions; recorded as refused. */
  readonly refusedFields?: ReadonlyMap<
    string,
    { type: PendingConflict['type']; severity: PendingConflict['severity']; reason?: string }
  >;
}

export interface FieldMergeResult {
  readonly updates: Record<string, unknown>;
  readonly conflicts: PendingConflict[];
  readonly changed: boolean;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === 'bigint' && typeof b === 'number') return Number(a) === b;
  if (typeof a === 'number' && typeof b === 'bigint') return a === Number(b);
  if (a instanceof Date && typeof b === 'string') return a.toISOString() === b;
  if (typeof a === 'string' && b instanceof Date) return a === b.toISOString();
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    return canonicalJson(a) === canonicalJson(b);
  }
  return false;
}

/**
 * Field-by-field merge for state operations (CONFLICT_RESOLUTION.md §3).
 *
 * For each changed field:
 * - server === base  -> apply new value
 * - server === next  -> already matches, no-op
 * - otherwise        -> keep server value and record FIELD_CLASH (or append if in appendOnClash)
 */
export function mergeFields(options: FieldMergeOptions): FieldMergeResult {
  const updates: Record<string, unknown> = {};
  const conflicts: PendingConflict[] = [];
  const appendSet = new Set(options.appendOnClash ?? []);

  for (const [field, nextValue] of Object.entries(options.changes)) {
    const baseValue = options.base[field];
    const serverValue = options.current[field];

    const refused = options.refusedFields?.get(field);
    if (refused) {
      conflicts.push({
        type: refused.type,
        severity: refused.severity,
        entityType: options.entityType,
        entityId: options.entityId,
        ...(options.branchId !== undefined ? { branchId: options.branchId } : {}),
        details: {
          field,
          base: baseValue ?? null,
          server: serverValue ?? null,
          refused: nextValue ?? null,
          ...(refused.reason ? { reason: refused.reason } : {}),
        },
      });
      continue;
    }

    if (valuesEqual(serverValue, nextValue)) {
      continue;
    }

    if (valuesEqual(serverValue, baseValue)) {
      updates[field] = nextValue;
      continue;
    }

    // Clash: server moved away from base to a different value.
    if (appendSet.has(field) && typeof serverValue === 'string' && typeof nextValue === 'string') {
      const combined = `${serverValue}\n---\n${nextValue}`;
      updates[field] = combined;
      conflicts.push({
        type: 'FIELD_CLASH',
        severity: 'INFO',
        entityType: options.entityType,
        entityId: options.entityId,
        ...(options.branchId !== undefined ? { branchId: options.branchId } : {}),
        details: {
          field,
          base: baseValue ?? null,
          server: serverValue,
          refused: nextValue,
          merged: combined,
        },
      });
    } else {
      conflicts.push({
        type: 'FIELD_CLASH',
        severity: 'WARNING',
        entityType: options.entityType,
        entityId: options.entityId,
        ...(options.branchId !== undefined ? { branchId: options.branchId } : {}),
        details: {
          field,
          base: baseValue ?? null,
          server: serverValue ?? null,
          refused: nextValue ?? null,
        },
      });
    }
  }

  return { updates, conflicts, changed: Object.keys(updates).length > 0 };
}
