import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { TokenService } from './token.service.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256Hex } from '../common/crypto.js';
import { ApiError } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { AppConfigToken } from '../config.provider.js';
import type { AppConfig } from '../config.js';
import {
  deviceTokenSigningMessage,
  isValidP256PublicJwk,
  verifyDeviceSignature,
  type DevicePublicKeyJwk,
} from './device-crypto.js';

const CHALLENGE_TTL_MS = 120_000;

function parseTtlSeconds(ttl: string): number {
  const match = /^(\d+)([smhd])?$/.exec(ttl.trim());
  if (!match) return 900;
  const value = Number(match[1]);
  const unit = match[2] ?? 's';
  if (unit === 'm') return value * 60;
  if (unit === 'h') return value * 3600;
  if (unit === 'd') return value * 86400;
  return value;
}

@Injectable()
export class DeviceAuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AppConfigToken) private readonly config: AppConfig,
  ) {}

  /**
   * Issues a single-use nonce. Unknown device ids get a nonce too and are
   * answered exactly like known ones; only the token step tells them apart
   * (API_SPECIFICATION §2).
   */
  async createChallenge(input: {
    deviceId: string;
    purpose: 'TOKEN' | 'QUARANTINE';
  }): Promise<{ nonce: string; expiresAt: Date }> {
    const nonce = randomToken();
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    await this.prisma.platform(async (tx) => {
      const device = await tx.device.findUnique({ where: { id: input.deviceId } });
      if (!device) return;
      await tx.deviceChallenge.create({
        data: {
          id: uuidv7(),
          deviceId: device.id,
          purpose: input.purpose,
          nonceHash: sha256Hex(nonce),
          expiresAt,
        },
      });
    });
    return { nonce, expiresAt };
  }

  async exchangeToken(input: {
    deviceId: string;
    nonce: string;
    signature: string;
    ip: string;
  }): Promise<{
    accessToken: string;
    expiresIn: number;
    syncEpoch: string;
    serverTime: Date;
  }> {
    const nonceHash = sha256Hex(input.nonce);
    const challenge = await this.prisma.platform(async (tx) =>
      tx.deviceChallenge.findUnique({ where: { nonceHash } }),
    );
    const now = new Date();
    if (
      !challenge ||
      challenge.deviceId !== input.deviceId ||
      challenge.purpose !== 'TOKEN' ||
      challenge.usedAt !== null ||
      challenge.expiresAt <= now
    ) {
      throw new ApiError(401, 'BAD_SIGNATURE', 'Device signature could not be verified');
    }
    const device = await this.prisma.platform(async (tx) =>
      tx.device.findUnique({ where: { id: challenge.deviceId } }),
    );
    if (!device || !isValidP256PublicJwk(device.publicKey)) {
      throw new ApiError(401, 'BAD_SIGNATURE', 'Device signature could not be verified');
    }
    const publicKey = device.publicKey as unknown as DevicePublicKeyJwk;
    const message = deviceTokenSigningMessage(device.id, input.nonce);
    if (!verifyDeviceSignature(publicKey, message, input.signature)) {
      throw new ApiError(401, 'BAD_SIGNATURE', 'Device signature could not be verified');
    }

    const consumed = await this.prisma.platform(async (tx) =>
      tx.deviceChallenge.updateMany({
        where: { id: challenge.id, usedAt: null },
        data: { usedAt: now },
      }),
    );
    if (consumed.count !== 1) {
      throw new ApiError(401, 'BAD_SIGNATURE', 'Device signature could not be verified');
    }

    if (device.status !== 'ACTIVE') {
      await this.prisma.tenant(device.organizationId, async (tx) => {
        await this.audit.log(tx, {
          organizationId: device.organizationId,
          actorType: 'DEVICE',
          actorId: device.id,
          deviceId: device.id,
          action: 'device.token_refused',
          entityType: 'device',
          entityId: device.id,
          ip: input.ip,
        });
      });
      throw new ApiError(403, 'DEVICE_REVOKED', 'This device has been revoked or replaced', [
        { path: 'deviceId', code: 'device_revoked' },
      ]);
    }

    const expiresIn = parseTtlSeconds(this.config.deviceTokenTtl);
    const session = await this.prisma.tenant(
      device.organizationId,
      async (tx: Prisma.TransactionClient) => {
        const head = await tx.organizationSyncHead.findUnique({
          where: { organizationId: device.organizationId },
        });
        const jti = uuidv7();
        const issuedAt = now;
        const expiresAt = new Date(now.getTime() + expiresIn * 1000);
        await tx.deviceSession.create({
          data: {
            id: uuidv7(),
            organizationId: device.organizationId,
            deviceId: device.id,
            tokenJti: jti,
            issuedAt,
            expiresAt,
            ip: input.ip,
          },
        });
        await tx.device.update({
          where: { id: device.id },
          data: { lastSeenAt: now },
        });
        const accessToken = await this.tokens.signDeviceAccessToken({
          deviceId: device.id,
          organizationId: device.organizationId,
          branchId: device.branchId,
          jti,
        });
        return { accessToken, syncEpoch: head?.syncEpoch ?? '' };
      },
    );

    return {
      accessToken: session.accessToken,
      expiresIn,
      syncEpoch: session.syncEpoch,
      serverTime: now,
    };
  }
}
