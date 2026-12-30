import type { Request, Response } from 'express';
import { randomToken } from '../common/crypto.js';
import type { AppConfig } from '../config.js';

export const REFRESH_COOKIE = 'pos_refresh';
export const CSRF_COOKIE = 'pos_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const REFRESH_PATH = '/v1/auth';

function baseCookieOptions(config: AppConfig) {
  return {
    secure: config.nodeEnv !== 'test',
    sameSite: 'strict' as const,
    path: REFRESH_PATH,
  };
}

export function setAuthCookies(
  res: Response,
  config: AppConfig,
  tokens: { refreshToken: string; refreshExpiresAt: Date },
): string {
  const csrfToken = randomToken();
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...baseCookieOptions(config),
    httpOnly: true,
    expires: tokens.refreshExpiresAt,
  });
  res.cookie(CSRF_COOKIE, csrfToken, {
    ...baseCookieOptions(config),
    httpOnly: false,
    expires: tokens.refreshExpiresAt,
  });
  return csrfToken;
}

export function clearAuthCookies(res: Response, config: AppConfig): void {
  res.clearCookie(REFRESH_COOKIE, baseCookieOptions(config));
  res.clearCookie(CSRF_COOKIE, baseCookieOptions(config));
}

export function readCookie(req: Request, name: string): string | undefined {
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const value = cookies?.[name];
  return typeof value === 'string' ? value : undefined;
}
