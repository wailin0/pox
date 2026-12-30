import { z } from 'zod';
import { validationFailed, type FieldError } from './errors.js';

/** Validates input with a Zod schema and maps failures to 422 VALIDATION_FAILED. */
export function parseWith<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const errors: FieldError[] = result.error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
    code: issue.code,
    message: issue.message,
  }));
  throw validationFailed(errors);
}

export function parseUuid(value: string, field = 'id'): string {
  const schema = z.string().uuid();
  const result = schema.safeParse(value);
  if (!result.success) {
    throw validationFailed([{ path: field, code: 'invalid_uuid' }], `Invalid ${field}`);
  }
  return result.data;
}

/** Non-empty trimmed string helper (input shapes are validated, not mutated otherwise). */
export const trimmedString = (min: number, max: number) => z.string().trim().min(min).max(max);
