import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ApiError, unauthenticated } from '../common/errors.js';
import { TokenService } from './token.service.js';
import type { AuthenticatedRequest, DeviceAuthContext } from './auth.types.js';

function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Authenticates a device JWT and re-checks its status on every call, so a
 * revoked or replaced device is refused immediately (DEVICE_MANAGEMENT §5).
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = bearerToken(request.headers.authorization);
    if (!token) throw unauthenticated();
    let claims;
    try {
      claims = await this.tokens.verifyDeviceToken(token);
    } catch {
      throw unauthenticated('Invalid or expired device token');
    }
    const result = await this.prisma.tenant(claims.organizationId, async (tx) => {
      const session = await tx.deviceSession.findFirst({
        where: {
          organizationId: claims.organizationId,
          deviceId: claims.deviceId,
          tokenJti: claims.jti,
        },
      });
      if (!session || session.expiresAt <= new Date()) {
        return { kind: 'unauthenticated' as const };
      }
      const device = await tx.device.findFirst({
        where: { id: claims.deviceId, organizationId: claims.organizationId },
      });
      if (!device) return { kind: 'unauthenticated' as const };
      if (device.status === 'REVOKED' || device.status === 'REPLACED') {
        return { kind: 'revoked' as const };
      }
      if (device.branchId !== claims.branchId) {
        return { kind: 'unauthenticated' as const };
      }
      const ctx: DeviceAuthContext = {
        organizationId: device.organizationId,
        branchId: device.branchId,
        deviceId: device.id,
        deviceCode: device.deviceCode,
      };
      return { kind: 'ok' as const, ctx };
    });
    if (result.kind === 'revoked') {
      throw new ApiError(403, 'DEVICE_REVOKED', 'This device has been revoked or replaced');
    }
    if (result.kind !== 'ok') throw unauthenticated('Device session is no longer valid');
    request.deviceAuth = result.ctx;
    return true;
  }
}
