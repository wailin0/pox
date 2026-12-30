import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { TokenService, type PlatformTokenClaims } from './token.service.js';
import { unauthenticated } from '../common/errors.js';

export interface PlatformRequest extends Request {
  platformAuth?: PlatformTokenClaims;
}

function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

@Injectable()
export class PlatformAuthGuard implements CanActivate {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PlatformRequest>();
    const token = bearerToken(request.headers.authorization);
    if (!token) throw unauthenticated();
    let claims: PlatformTokenClaims;
    try {
      claims = await this.tokens.verifyPlatformToken(token);
    } catch {
      throw unauthenticated('Invalid or expired platform token');
    }
    const admin = await this.prisma.platform(async (tx) =>
      tx.platformAdmin.findUnique({
        where: { id: claims.adminId },
        include: { user: true },
      }),
    );
    if (!admin || admin.userId !== claims.userId || admin.user.status !== 'ACTIVE') {
      throw unauthenticated('Platform operator account is not active');
    }
    request.platformAuth = claims;
    return true;
  }
}

export const CurrentPlatform = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PlatformTokenClaims => {
    const request = ctx.switchToHttp().getRequest<PlatformRequest>();
    if (!request.platformAuth) throw unauthenticated();
    return request.platformAuth;
  },
);
