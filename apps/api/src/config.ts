/**
 * Runtime configuration from environment variables. Secrets are read once and
 * never logged. See DEPLOYMENT.md §4 and SECURITY.md §4.
 */
export interface AppConfig {
  readonly nodeEnv: string;
  readonly port: number;
  readonly databaseUrl: string;
  /** Test-only: run each tenant transaction under this non-owner role. */
  readonly dbRlsRole: string | undefined;
  readonly jwtPrivateJwk: string | undefined;
  readonly jwtPublicJwk: string | undefined;
  readonly jwtKid: string;
  readonly accessTokenTtl: string;
  readonly deviceTokenTtl: string;
  readonly refreshTokenTtlDays: number;
  readonly webOrigins: readonly string[];
  readonly exposeDevTokens: boolean;
}

function parseOrigins(value: string | undefined): readonly string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  return {
    nodeEnv,
    port: Number(env.PORT ?? 3000),
    databaseUrl: env.DATABASE_URL ?? '',
    dbRlsRole: env.DB_RLS_ROLE && env.DB_RLS_ROLE.length > 0 ? env.DB_RLS_ROLE : undefined,
    jwtPrivateJwk: env.JWT_PRIVATE_JWK,
    jwtPublicJwk: env.JWT_PUBLIC_JWK,
    jwtKid: env.JWT_KID ?? 'dev-1',
    accessTokenTtl: env.ACCESS_TOKEN_TTL ?? '15m',
    deviceTokenTtl: env.DEVICE_TOKEN_TTL ?? '15m',
    refreshTokenTtlDays: Number(env.REFRESH_TOKEN_TTL_DAYS ?? 30),
    webOrigins: parseOrigins(env.WEB_ORIGINS),
    exposeDevTokens: env.EXPOSE_DEV_TOKENS === 'true',
  };
}
