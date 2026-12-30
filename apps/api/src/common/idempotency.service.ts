import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { canonicalJson, sha256 } from './crypto.js';
import { conflict, validationFailed } from './errors.js';
import { uuidv7 } from './ids.js';

export interface IdempotentResult {
  readonly status: number;
  readonly body?: unknown;
}

const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Idempotency-Key for non-sync POSTs that create (API_SPECIFICATION §1): kept
 * 24 h; the same key with a different body returns 409.
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async run(
    scope: string,
    key: string | undefined,
    body: unknown,
    fn: () => Promise<IdempotentResult>,
  ): Promise<IdempotentResult> {
    if (key === undefined || key.length === 0) {
      return fn();
    }
    if (key.length > 200) {
      throw validationFailed([{ path: 'Idempotency-Key', code: 'too_big' }]);
    }
    const requestHash: Uint8Array<ArrayBuffer> = Uint8Array.from(sha256(canonicalJson(body)));
    const now = new Date();
    const existing = await this.prisma.idempotencyKey.findUnique({
      where: { scope_key: { scope, key } },
    });
    if (existing && existing.expiresAt > now) {
      if (!Buffer.from(existing.requestHash).equals(Buffer.from(requestHash))) {
        throw conflict(
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was used with a different body',
        );
      }
      if (existing.statusCode !== null) {
        return { status: existing.statusCode, body: existing.response ?? undefined };
      }
      throw conflict('IDEMPOTENCY_IN_FLIGHT', 'This Idempotency-Key is still being processed');
    }
    if (existing) {
      await this.prisma.idempotencyKey.delete({ where: { id: existing.id } });
    }
    let row;
    try {
      row = await this.prisma.idempotencyKey.create({
        data: {
          id: uuidv7(),
          scope,
          key,
          requestHash,
          expiresAt: new Date(now.getTime() + TTL_MS),
        },
      });
    } catch {
      throw conflict('IDEMPOTENCY_IN_FLIGHT', 'This Idempotency-Key is still being processed');
    }
    try {
      const result = await fn();
      await this.prisma.idempotencyKey.update({
        where: { id: row.id },
        data: {
          statusCode: result.status,
          response:
            result.body === undefined
              ? Prisma.JsonNull
              : (JSON.parse(JSON.stringify(result.body)) as Prisma.InputJsonValue),
        },
      });
      return result;
    } catch (error) {
      await this.prisma.idempotencyKey.deleteMany({ where: { id: row.id } });
      throw error;
    }
  }
}
