import { z } from 'zod';
import { validationFailed, type FieldError } from './errors.js';

export interface ListQuery {
  readonly limit: number;
  readonly cursor: string | null;
}

const listQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).optional(),
    cursor: z.string().min(1).max(200).optional(),
  })
  .passthrough();

export function parseListQuery(query: unknown): ListQuery {
  const parsed = listQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    const errors: FieldError[] = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'query',
      code: issue.code,
      message: issue.message,
    }));
    throw validationFailed(errors);
  }
  return { limit: parsed.data.limit ?? 50, cursor: parsed.data.cursor ?? null };
}

export interface ListResponse<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
}

/**
 * Applies the list convention (API_SPECIFICATION §1): `?limit=50&cursor=…`
 * returns `{items, nextCursor}`. Rows must be stably ordered by `id`.
 */
export function paginate<T extends { id: string }>(
  rows: readonly T[],
  query: ListQuery,
): ListResponse<T> {
  let start = 0;
  if (query.cursor !== null) {
    const index = rows.findIndex((row) => row.id === query.cursor);
    if (index === -1) {
      throw validationFailed([{ path: 'cursor', code: 'invalid_cursor' }]);
    }
    start = index + 1;
  }
  const items = rows.slice(start, start + query.limit);
  const hasMore = start + query.limit < rows.length;
  const last = items[items.length - 1];
  return { items, nextCursor: hasMore && last ? last.id : null };
}
