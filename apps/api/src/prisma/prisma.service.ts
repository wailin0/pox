import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaClient, type Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import type { AppConfig } from '../config.js';
import { AppConfigToken } from '../config.provider.js';

/**
 * Prisma client plus the tenant transaction helpers.
 *
 * Every tenant-scoped write and read runs inside `tenant()` / `platform()`:
 * the organization id comes from the authenticated token (never from a body),
 * is set with transaction-local `set_config`, and the non-owner application
 * role makes Row Level Security apply (DATABASE_SCHEMA §12; ADR-54).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly config: AppConfig;

  constructor(@Inject(AppConfigToken) config: AppConfig) {
    // PGlite (tests) accepts a single session, so the test pool is size 1.
    const adapter = new PrismaPg({
      connectionString: config.databaseUrl,
      ...(config.dbRlsRole !== undefined ? { max: 1 } : {}),
    });
    super({ adapter });
    this.config = config;
  }

  async onModuleInit(): Promise<void> {
    if (!this.config.databaseUrl) {
      throw new Error('DATABASE_URL is required');
    }
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Test/dev only: switch the current transaction to the non-owner app role. */
  private async enterAppRole(tx: Prisma.TransactionClient): Promise<void> {
    if (this.config.dbRlsRole === 'pos_app') {
      // Fixed identifier; executed only when DB_RLS_ROLE=pos_app (tests).
      await tx.$executeRaw`SET LOCAL ROLE pos_app`;
    } else if (this.config.dbRlsRole !== undefined) {
      throw new Error('Unsupported DB_RLS_ROLE; only pos_app can be assumed for tests');
    }
  }

  /**
   * Runs a callback inside one transaction scoped to an organization.
   * `app.org_id` is transaction-local and resets at COMMIT/ROLLBACK.
   */
  async tenant<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.$transaction(
      async (tx) => {
        await this.enterAppRole(tx);
        await tx.$queryRaw`SELECT set_config('app.org_id', ${organizationId}, true)`;
        return fn(tx);
      },
      { maxWait: 15_000, timeout: 20_000 },
    );
  }

  /**
   * Platform-operator scope: sets `app.platform = 'on'` for this transaction
   * only. Used by platform-audience routes and by auth services that must find
   * a tenant row by an unguessable token before entering tenant scope.
   */
  async platform<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.$transaction(
      async (tx) => {
        await this.enterAppRole(tx);
        await tx.$queryRaw`SELECT set_config('app.platform', 'on', true)`;
        return fn(tx);
      },
      { maxWait: 15_000, timeout: 20_000 },
    );
  }

  logStartup(): void {
    this.logger.log('Database connected');
  }
}
