import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SignJWT, generateKeyPair, importJWK, jwtVerify, type JWK } from 'jose';
import { loadConfig, type AppConfig } from '../config.js';
import { AppConfigToken } from '../config.provider.js';

export const JWT_ISSUER = 'pos-api';
export const USER_AUDIENCE = 'pos-user';
export const DEVICE_AUDIENCE = 'pos-device';
export const PLATFORM_AUDIENCE = 'pos-platform';
export const ENTITLEMENT_AUDIENCE = 'pos-entitlement';

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
type VerifyingKey = Awaited<ReturnType<typeof generateKeyPair>>['publicKey'];

export interface UserTokenClaims {
  readonly userId: string;
  readonly organizationId: string;
  readonly memberId: string;
}

export interface DeviceTokenClaims {
  readonly deviceId: string;
  readonly organizationId: string;
  readonly branchId: string;
  readonly jti: string;
}

export interface EntitlementClaims {
  readonly organizationId: string;
  readonly plan: string;
  readonly entitlements: Record<string, unknown>;
  readonly issuedAt: string;
  readonly validUntil: string;
}

export interface PlatformTokenClaims {
  readonly adminId: string;
  readonly userId: string;
  readonly role: string;
}

@Injectable()
export class TokenService implements OnModuleInit {
  private readonly logger = new Logger(TokenService.name);
  private readonly config: AppConfig | undefined;
  private privateKey!: SigningKey;
  private publicKey!: VerifyingKey;

  constructor(@Inject(AppConfigToken) config?: AppConfig) {
    this.config = config;
  }

  async onModuleInit(): Promise<void> {
    const config = this.config ?? loadConfig();
    if (config.jwtPrivateJwk && config.jwtPublicJwk) {
      const privateJwk = JSON.parse(config.jwtPrivateJwk) as JWK;
      const publicJwk = JSON.parse(config.jwtPublicJwk) as JWK;
      this.privateKey = (await importJWK(privateJwk, 'ES256')) as SigningKey;
      this.publicKey = (await importJWK(publicJwk, 'ES256')) as VerifyingKey;
    } else {
      if (config.nodeEnv === 'production') {
        throw new Error('JWT_PRIVATE_JWK and JWT_PUBLIC_JWK are required in production');
      }
      const pair = await generateKeyPair('ES256', { extractable: true });
      this.privateKey = pair.privateKey;
      this.publicKey = pair.publicKey;
      this.logger.warn('Using an ephemeral ES256 signing key (development/test only)');
    }
  }

  private get kid(): string {
    return (this.config ?? loadConfig()).jwtKid;
  }

  private get keyConfig(): AppConfig {
    return this.config ?? loadConfig();
  }

  async signUserAccessToken(claims: UserTokenClaims): Promise<string> {
    return new SignJWT({ org: claims.organizationId, member: claims.memberId, typ: 'user' })
      .setProtectedHeader({ alg: 'ES256', kid: this.kid })
      .setIssuer(JWT_ISSUER)
      .setAudience(USER_AUDIENCE)
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime(this.keyConfig.accessTokenTtl)
      .sign(this.privateKey);
  }

  async signDeviceAccessToken(claims: DeviceTokenClaims): Promise<string> {
    return new SignJWT({ org: claims.organizationId, branch: claims.branchId, typ: 'device' })
      .setProtectedHeader({ alg: 'ES256', kid: this.kid })
      .setIssuer(JWT_ISSUER)
      .setAudience(DEVICE_AUDIENCE)
      .setSubject(claims.deviceId)
      .setJti(claims.jti)
      .setIssuedAt()
      .setExpirationTime(this.keyConfig.deviceTokenTtl)
      .sign(this.privateKey);
  }

  async signEntitlementToken(input: {
    organizationId: string;
    plan: string;
    entitlements: Record<string, unknown>;
    validUntil: Date;
  }): Promise<string> {
    return new SignJWT({
      org: input.organizationId,
      plan: input.plan,
      entitlements: input.entitlements,
    })
      .setProtectedHeader({ alg: 'ES256', kid: this.kid })
      .setIssuer(JWT_ISSUER)
      .setAudience(ENTITLEMENT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(Math.floor(input.validUntil.getTime() / 1000))
      .sign(this.privateKey);
  }

  async signPlatformAccessToken(claims: PlatformTokenClaims): Promise<string> {
    return new SignJWT({ typ: 'platform', role: claims.role, admin: claims.adminId })
      .setProtectedHeader({ alg: 'ES256', kid: this.kid })
      .setIssuer(JWT_ISSUER)
      .setAudience(PLATFORM_AUDIENCE)
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime(this.keyConfig.accessTokenTtl)
      .sign(this.privateKey);
  }

  async verifyPlatformToken(token: string): Promise<PlatformTokenClaims> {
    const { payload } = await jwtVerify(token, this.publicKey, {
      issuer: JWT_ISSUER,
      audience: PLATFORM_AUDIENCE,
    });
    const userId = payload.sub;
    const adminId = payload.admin;
    const role = payload.role;
    if (typeof userId !== 'string' || typeof adminId !== 'string' || typeof role !== 'string') {
      throw new Error('Malformed platform token claims');
    }
    return { adminId, userId, role };
  }

  async verifyUserToken(token: string): Promise<UserTokenClaims> {
    const { payload } = await jwtVerify(token, this.publicKey, {
      issuer: JWT_ISSUER,
      audience: USER_AUDIENCE,
    });
    const userId = payload.sub;
    const organizationId = payload.org;
    const memberId = payload.member;
    if (
      typeof userId !== 'string' ||
      typeof organizationId !== 'string' ||
      typeof memberId !== 'string'
    ) {
      throw new Error('Malformed user token claims');
    }
    return { userId, organizationId, memberId };
  }

  async verifyDeviceToken(token: string): Promise<DeviceTokenClaims> {
    const { payload } = await jwtVerify(token, this.publicKey, {
      issuer: JWT_ISSUER,
      audience: DEVICE_AUDIENCE,
    });
    const deviceId = payload.sub;
    const organizationId = payload.org;
    const branchId = payload.branch;
    const jti = payload.jti;
    if (
      typeof deviceId !== 'string' ||
      typeof organizationId !== 'string' ||
      typeof branchId !== 'string' ||
      typeof jti !== 'string'
    ) {
      throw new Error('Malformed device token claims');
    }
    return { deviceId, organizationId, branchId, jti };
  }
}
