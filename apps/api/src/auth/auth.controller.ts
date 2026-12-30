import { Body, Controller, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppConfigToken } from '../config.provider.js';
import type { AppConfig } from '../config.js';
import { parseWith } from '../common/zod.js';
import {
  deviceChallengeSchema,
  deviceTokenSchema,
  forgotPasswordSchema,
  invitationAcceptSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../common/request-schemas.js';
import { forbidden, unauthenticated } from '../common/errors.js';
import { constantTimeEqual } from '../common/crypto.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { ClientIp, CurrentAuth, IdempotencyKey } from './auth.decorators.js';
import { UserAuthGuard } from './user-auth.guard.js';
import { AuthService } from './auth.service.js';
import { PlatformAuthService } from './platform-auth.service.js';
import { platformLoginSchema } from '../common/request-schemas.js';
import { DeviceAuthService } from './device-auth.service.js';
import type { AuthContext } from './auth.types.js';
import {
  clearAuthCookies,
  CSRF_COOKIE,
  CSRF_HEADER,
  readCookie,
  REFRESH_COOKIE,
  setAuthCookies,
} from './cookies.js';

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(DeviceAuthService) private readonly deviceAuth: DeviceAuthService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
    @Inject(AppConfigToken) private readonly config: AppConfig,
  ) {}

  @Post('register')
  @HttpCode(201)
  async register(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
    @IdempotencyKey() key: string | undefined,
    @ClientIp() ip: string,
  ): Promise<unknown> {
    this.rateLimit.consume('register', ip, 20);
    const input = parseWith(registerSchema, body);
    let fresh: Awaited<ReturnType<AuthService['register']>> | undefined;
    const result = await this.idempotency.run('auth.register', key, input, async () => {
      fresh = await this.auth.register(input);
      return {
        status: 201,
        body: {
          user: fresh.user,
          organization: fresh.organization,
          branch: fresh.branch,
          accessToken: fresh.tokens.accessToken,
        },
      };
    });
    if (fresh) {
      setAuthCookies(res, this.config, fresh.tokens);
    }
    res.status(result.status);
    return result.body;
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
    @ClientIp() ip: string,
  ): Promise<unknown> {
    this.rateLimit.consume('login', ip, 30);
    const input = parseWith(loginSchema, body);
    const result = await this.auth.login(input, ip);
    setAuthCookies(res, this.config, result.tokens);
    return {
      accessToken: result.accessToken,
      user: result.user,
      memberships: result.memberships,
    };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @ClientIp() ip: string,
  ): Promise<{ accessToken: string }> {
    this.rateLimit.consume('refresh', ip, 60);
    const headerValue = req.headers[CSRF_HEADER];
    const header = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    const cookieToken = readCookie(req, CSRF_COOKIE);
    if (!header || !cookieToken || !constantTimeEqual(header, cookieToken)) {
      throw forbidden('Missing or invalid CSRF token');
    }
    if (this.config.webOrigins.length > 0) {
      const origin = req.headers.origin;
      if (origin === undefined || !this.config.webOrigins.includes(origin)) {
        throw forbidden('Origin is not allowed');
      }
    }
    const refreshToken = readCookie(req, REFRESH_COOKIE);
    if (!refreshToken) throw unauthenticated('Missing refresh token');
    const result = await this.auth.refresh(refreshToken);
    setAuthCookies(res, this.config, result.tokens);
    return { accessToken: result.accessToken };
  }

  @Post('logout')
  @HttpCode(204)
  @UseGuards(UserAuthGuard)
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(auth.userId, readCookie(req, REFRESH_COOKIE));
    clearAuthCookies(res, this.config);
  }

  @Post('password/forgot')
  @HttpCode(202)
  async forgotPassword(
    @Body() body: unknown,
    @ClientIp() ip: string,
  ): Promise<{ devResetToken?: string }> {
    this.rateLimit.consume('password-forgot', ip, 10);
    const input = parseWith(forgotPasswordSchema, body);
    const token = await this.auth.requestPasswordReset(input.identifier);
    // Development/test aid only (EXPOSE_DEV_TOKENS); in production the token
    // is delivered by the mailer and the response is always 202 with no body.
    if (token && this.config.exposeDevTokens) {
      return { devResetToken: token };
    }
    return {};
  }

  @Post('password/reset')
  @HttpCode(204)
  async resetPassword(@Body() body: unknown, @ClientIp() ip: string): Promise<void> {
    this.rateLimit.consume('password-reset', ip, 20);
    const input = parseWith(resetPasswordSchema, body);
    await this.auth.resetPassword(input.token, input.password, ip);
  }

  @Post('invitations/accept')
  @HttpCode(201)
  async acceptInvitation(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
    @ClientIp() ip: string,
  ): Promise<unknown> {
    this.rateLimit.consume('invitation-accept', ip, 20);
    const input = parseWith(invitationAcceptSchema, body);
    const result = await this.auth.acceptInvitation(input, ip);
    setAuthCookies(res, this.config, result.tokens);
    return {
      user: result.user,
      organization: result.organization,
      accessToken: result.tokens.accessToken,
    };
  }

  @Post('device-challenge')
  @HttpCode(200)
  async deviceChallenge(@Body() body: unknown, @ClientIp() ip: string): Promise<unknown> {
    this.rateLimit.consume('device-challenge', ip, 120);
    const input = parseWith(deviceChallengeSchema, body);
    return this.deviceAuth.createChallenge(input);
  }

  @Post('device-token')
  @HttpCode(200)
  async deviceToken(@Body() body: unknown, @ClientIp() ip: string): Promise<unknown> {
    this.rateLimit.consume('device-token', ip, 120);
    const input = parseWith(deviceTokenSchema, body);
    return this.deviceAuth.exchangeToken({ ...input, ip });
  }
}

@Controller('platform/auth')
export class PlatformAuthController {
  constructor(
    @Inject(PlatformAuthService) private readonly platformAuth: PlatformAuthService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @ClientIp() ip: string): Promise<{ accessToken: string }> {
    this.rateLimit.consume('platform-login', ip, 20);
    const input = parseWith(platformLoginSchema, body);
    return this.platformAuth.login(input);
  }
}
