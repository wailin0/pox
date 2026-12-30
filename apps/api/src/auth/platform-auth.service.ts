import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { TokenService } from './token.service.js';
import { verifySecret } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(secret: string): Buffer {
  const clean = secret.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error('Invalid base32 TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits), accepting one step of clock skew. */
export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  let key: Buffer;
  try {
    key = decodeBase32(secret);
  } catch {
    return false;
  }
  const counter = Math.floor(now / 1000 / 30);
  for (const offset of [-1, 0, 1]) {
    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64BE(BigInt(counter + offset));
    const digest = createHmac('sha1', key).update(buffer).digest();
    const last = digest[digest.length - 1] ?? 0;
    const position = last & 0x0f;
    const binary =
      (((digest[position] ?? 0) & 0x7f) << 24) |
      ((digest[position + 1] ?? 0) << 16) |
      ((digest[position + 2] ?? 0) << 8) |
      (digest[position + 3] ?? 0);
    const otp = String(binary % 1_000_000).padStart(6, '0');
    if (otp === code) return true;
  }
  return false;
}

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

@Injectable()
export class PlatformAuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {}

  async login(input: {
    email: string;
    password: string;
    totp: string;
  }): Promise<{ accessToken: string }> {
    const user = await this.prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
    const admin = user
      ? await this.prisma.platformAdmin.findFirst({ where: { userId: user.id } })
      : null;
    if (!user || !user.passwordHash || user.status !== 'ACTIVE' || !admin) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
    }
    const now = new Date();
    if (user.lockedUntil && user.lockedUntil > now) {
      throw new ApiError(423, 'LOCKED', 'Account is temporarily locked');
    }
    const passwordOk = await verifySecret(user.passwordHash, input.password);
    const totpOk = verifyTotp(admin.totpSecretEncrypted, input.totp, now.getTime());
    if (!passwordOk || !totpOk) {
      const failed = user.failedLoginCount + 1;
      const lockedUntil =
        failed >= MAX_FAILED ? new Date(now.getTime() + LOCK_MINUTES * 60 * 1000) : null;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: failed, lockedUntil, updatedAt: now },
      });
      await this.prisma.platform(async (tx) => {
        await tx.auditLog.create({
          data: {
            id: uuidv7(),
            organizationId: null,
            actorType: 'PLATFORM',
            actorId: user.id,
            action: 'platform.login_failed',
            entityType: 'platform_admin',
            entityId: admin.id,
            ip: null,
            occurredAt: now,
            receivedAt: now,
          },
        });
      });
      if (lockedUntil) throw new ApiError(423, 'LOCKED', 'Account is temporarily locked');
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, updatedAt: now },
    });
    await this.prisma.platform(async (tx) => {
      await tx.auditLog.create({
        data: {
          id: uuidv7(),
          organizationId: null,
          actorType: 'PLATFORM',
          actorId: user.id,
          action: 'platform.login',
          entityType: 'platform_admin',
          entityId: admin.id,
          ip: null,
          occurredAt: now,
          receivedAt: now,
        },
      });
    });
    const accessToken = await this.tokens.signPlatformAccessToken({
      adminId: admin.id,
      userId: user.id,
      role: admin.role,
    });
    return { accessToken };
  }
}
