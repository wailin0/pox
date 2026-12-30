import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  CONFLICT_RESOLUTIONS,
  operationEnvelopeSchema,
  pushRequestSchema,
  type OperationEnvelope,
  type PushRequest,
} from '@pos/validation';
import { DeviceAuthGuard } from '../auth/device-auth.guard.js';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import {
  ClientIp,
  CurrentAuth,
  CurrentDevice,
  RequirePermissions,
} from '../auth/auth.decorators.js';
import type { AuthContext, DeviceAuthContext } from '../auth/auth.types.js';
import { ApiError, validationFailed } from '../common/errors.js';
import { parseListQuery } from '../common/pagination.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { SyncService } from './sync.service.js';

const bootstrapCompleteSchema = z
  .object({
    counts: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict();

const quarantineUploadSchema = z
  .object({
    deviceId: z.string().uuid(),
    nonce: z.string().min(20).max(200),
    signature: z.string().min(20).max(200),
    operations: z.array(z.unknown()).min(1).max(100),
  })
  .strict();

const recoveryImportSchema = z
  .object({
    originDeviceId: z.string().uuid(),
    operations: z.array(z.unknown()).min(1).max(100),
    allowUnknownOrigin: z.boolean().optional(),
  })
  .strict();

const resolveConflictSchema = z
  .object({
    resolution: z.enum(CONFLICT_RESOLUTIONS),
    note: z.string().min(1).max(2000),
  })
  .strict();

const decideQuarantineSchema = z
  .object({
    decision: z.enum(['APPLY', 'DISCARD']),
    reason: z.string().max(1000).optional(),
  })
  .strict();

const decideQuarantineBatchSchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(100),
    decision: z.enum(['APPLY', 'DISCARD']),
    reason: z.string().max(1000).optional(),
  })
  .strict();

const MAX_BATCH_BYTES = 512 * 1024;
const MAX_SINGLE_OP_BYTES = 1024 * 1024;

function assertProtocolVersion(header: string | undefined, allowOldOnPush = false): void {
  if (header === undefined) return; // Tolerate omitted in dev/tests, enforce when sent.
  const ver = Number.parseInt(header, 10);
  if (ver !== 1 && !allowOldOnPush) {
    throw new ApiError(426, 'UPGRADE_REQUIRED', 'Sync protocol version 1 is required');
  }
}

@Controller('sync')
export class SyncController {
  constructor(
    @Inject(SyncService) private readonly sync: SyncService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  @Post('push')
  @HttpCode(200)
  @UseGuards(DeviceAuthGuard)
  async push(
    @CurrentDevice() device: DeviceAuthContext,
    @Headers('x-sync-protocol') protocol: string | undefined,
    @Body() body: unknown,
  ) {
    // Push is accepted even when protocol header signals an older client (SYNC_ENGINE §8).
    assertProtocolVersion(protocol, true);
    this.rateLimit.consume('sync-push', device.deviceId, 600);
    const serializedBytes = Buffer.byteLength(JSON.stringify(body ?? {}), 'utf8');
    const opsCount =
      typeof body === 'object' &&
      body !== null &&
      Array.isArray((body as { operations?: unknown }).operations)
        ? (body as { operations: unknown[] }).operations.length
        : 0;
    const maxBytes = opsCount === 1 ? MAX_SINGLE_OP_BYTES : MAX_BATCH_BYTES;
    if (serializedBytes > maxBytes) {
      throw new ApiError(413, 'BATCH_TOO_LARGE', 'Push batch exceeds size limit');
    }
    const parsed = pushRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          code: issue.code,
          message: issue.message,
        })),
      );
    }
    return this.sync.push(device, parsed.data as PushRequest);
  }

  @Get('pull')
  @UseGuards(DeviceAuthGuard)
  async pull(
    @CurrentDevice() device: DeviceAuthContext,
    @Headers('x-sync-protocol') protocol: string | undefined,
    @Query('cursor') rawCursor: string | undefined,
    @Query('limit') rawLimit: string | undefined,
  ) {
    assertProtocolVersion(protocol, false);
    this.rateLimit.consume('sync-pull', device.deviceId, 600);
    const cursor = rawCursor ? Math.max(0, Number.parseInt(rawCursor, 10) || 0) : 0;
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) || 200 : 200;
    return this.sync.pull(device, cursor, limit);
  }

  @Post('bootstrap')
  @HttpCode(200)
  @UseGuards(DeviceAuthGuard)
  async bootstrapStart(@CurrentDevice() device: DeviceAuthContext) {
    return this.sync.bootstrapStart(device);
  }

  @Get('bootstrap/:id/:entity')
  @UseGuards(DeviceAuthGuard)
  async bootstrapPage(
    @CurrentDevice() device: DeviceAuthContext,
    @Param('id') rawId: string,
    @Param('entity') entity: string,
    @Query('pageToken') pageToken: string | undefined,
  ) {
    this.rateLimit.consume('sync-bootstrap-page', device.deviceId, 600);
    return this.sync.bootstrapPage(device, parseUuid(rawId, 'id'), entity, pageToken);
  }

  @Post('bootstrap/:id/complete')
  @HttpCode(204)
  @UseGuards(DeviceAuthGuard)
  async bootstrapComplete(
    @CurrentDevice() device: DeviceAuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
  ): Promise<void> {
    const input = parseWith(bootstrapCompleteSchema, body);
    await this.sync.bootstrapComplete(device, parseUuid(rawId, 'id'), input.counts);
  }

  @Post('quarantine')
  @HttpCode(202)
  async quarantineUpload(@Body() body: unknown, @ClientIp() ip: string) {
    this.rateLimit.consume('sync-quarantine', ip, 60);
    const serializedBytes = Buffer.byteLength(JSON.stringify(body ?? {}), 'utf8');
    if (serializedBytes > MAX_BATCH_BYTES) {
      throw new ApiError(413, 'BATCH_TOO_LARGE', 'Quarantine batch exceeds 512 KB');
    }
    const input = parseWith(quarantineUploadSchema, body);
    return this.sync.quarantineUpload(input, ip);
  }

  @Post('recovery')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('device.manage')
  async recoveryImport(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const raw = parseWith(recoveryImportSchema, body);
    const operations: OperationEnvelope[] = [];
    for (const [idx, item] of raw.operations.entries()) {
      const parsedOp = operationEnvelopeSchema.safeParse(item);
      if (!parsedOp.success) {
        throw validationFailed(
          parsedOp.error.issues.map((issue) => ({
            path: ['operations', String(idx), ...issue.path.map(String)].join('.'),
            code: issue.code,
            message: issue.message,
          })),
        );
      }
      operations.push(parsedOp.data);
    }
    return this.sync.recoveryImport(
      auth,
      {
        originDeviceId: raw.originDeviceId,
        operations,
        allowUnknownOrigin: raw.allowUnknownOrigin,
      },
      ip,
    );
  }

  @Get('conflicts')
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('sync.resolve')
  async listConflicts(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const listQuery = parseListQuery(query);
    const status = typeof query.status === 'string' ? query.status : undefined;
    return this.sync.listConflicts(auth, { ...listQuery, status });
  }

  @Post('conflicts/:id/resolve')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('sync.resolve')
  async resolveConflict(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(resolveConflictSchema, body);
    return this.sync.resolveConflict(auth, parseUuid(rawId, 'id'), input, ip);
  }

  @Get('quarantine')
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('sync.resolve')
  async listQuarantine(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const listQuery = parseListQuery(query);
    const decision = typeof query.decision === 'string' ? query.decision : undefined;
    return this.sync.listQuarantine(auth, { ...listQuery, decision });
  }

  @Post('quarantine/decide-batch')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('sync.quarantine.decide')
  async decideQuarantineBatch(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(decideQuarantineBatchSchema, body);
    return this.sync.decideQuarantineBatch(auth, input, ip);
  }

  @Post('quarantine/:id/decide')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('sync.quarantine.decide')
  async decideQuarantine(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(decideQuarantineSchema, body);
    return this.sync.decideQuarantine(auth, parseUuid(rawId, 'id'), input, ip);
  }
}
