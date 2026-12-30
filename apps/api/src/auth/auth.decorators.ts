import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { PermissionCode } from '@pos/domain';
import type { AuthContext, DeviceAuthContext } from './auth.types.js';

export const PERMISSIONS_KEY = 'pos:permissions';

/** Requires the authenticated member to hold every listed permission code. */
export const RequirePermissions = (...codes: PermissionCode[]) =>
  SetMetadata(PERMISSIONS_KEY, codes);

export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const request = ctx.switchToHttp().getRequest<{ auth?: AuthContext }>();
    if (!request.auth) {
      throw new Error('UserAuthGuard did not run on this route');
    }
    return request.auth;
  },
);

export const CurrentDevice = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): DeviceAuthContext => {
    const request = ctx.switchToHttp().getRequest<{ deviceAuth?: DeviceAuthContext }>();
    if (!request.deviceAuth) {
      throw new Error('DeviceAuthGuard did not run on this route');
    }
    return request.deviceAuth;
  },
);

export const ClientIp = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const request = ctx.switchToHttp().getRequest<{ ip?: string }>();
  return request.ip ?? 'unknown';
});

export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const value = request.headers['idempotency-key'];
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value[0];
    return undefined;
  },
);
