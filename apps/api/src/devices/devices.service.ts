import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { TokenService } from '../auth/token.service.js';
import { conflict, notFound, paymentRequired, validationFailed } from '../common/errors.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { serializeDevice } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import { assertBranchAllowed } from '../common/access.js';
import type { DeviceCreateInput, HeartbeatInput } from '../common/request-schemas.js';
import type { AuthContext, DeviceAuthContext } from '../auth/auth.types.js';
import type { DevicePublicKeyJwk } from '../auth/device-crypto.js';

const DEVICE_INCLUDE = { syncState: true } satisfies Prisma.DeviceInclude;

type DeviceWithState = Prisma.DeviceGetPayload<{ include: typeof DEVICE_INCLUDE }>;

function samePublicKey(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return (
    left.kty === right.kty && left.crv === right.crv && left.x === right.x && left.y === right.y
  );
}

function toDeviceView(device: DeviceWithState) {
  return serializeDevice(device, device.syncState[0] ?? null);
}

@Injectable()
export class DevicesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {}

  private async activeFullCount(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<number> {
    return tx.device.count({
      where: { organizationId, status: 'ACTIVE', accessMode: 'FULL' },
    });
  }

  private async nextDeviceCode(
    tx: Prisma.TransactionClient,
    organizationId: string,
    branchId: string,
  ): Promise<string> {
    const existing = await tx.device.findMany({
      where: { organizationId, branchId },
      select: { deviceCode: true },
    });
    let max = 0;
    for (const row of existing) {
      const match = /^D(\d+)$/.exec(row.deviceCode);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `D${String(max + 1).padStart(2, '0')}`;
  }

  private async writeAuthorization(
    tx: Prisma.TransactionClient,
    organizationId: string,
    deviceId: string,
    action: 'REGISTERED' | 'REVOKED' | 'RESTORED' | 'REPLACED',
    actorMemberId: string,
    reason: string | null,
  ): Promise<void> {
    await tx.deviceAuthorization.create({
      data: {
        id: uuidv7(),
        organizationId,
        deviceId,
        action,
        actorMemberId,
        reason,
      },
    });
  }

  async register(auth: AuthContext, input: DeviceCreateInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const head = await this.changes.lockHead(tx, auth.organizationId);
      const branch = await tx.branch.findFirst({
        where: { id: input.branchId, organizationId: auth.organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!branch) {
        throw validationFailed([
          { path: 'branchId', code: 'invalid_reference', message: 'Unknown branch' },
        ]);
      }
      assertBranchAllowed(auth, branch.id);
      const publicKey = input.publicKey as DevicePublicKeyJwk;

      // Same installationId and key: retry-safe, return the existing device.
      const existingByInstallation = await tx.device.findFirst({
        where: { organizationId: auth.organizationId, installationId: input.installationId },
        include: DEVICE_INCLUDE,
        orderBy: { createdAt: 'desc' },
      });
      if (existingByInstallation) {
        if (!samePublicKey(existingByInstallation.publicKey, publicKey)) {
          throw conflict(
            'INSTALLATION_CONFLICT',
            'This installationId is already registered with a different key',
          );
        }
        return {
          deviceId: existingByInstallation.id,
          deviceCode: existingByInstallation.deviceCode,
          syncEpoch: head.syncEpoch,
        };
      }

      let replaced: DeviceWithState | null = null;
      if (input.replacesDeviceId !== undefined) {
        replaced = await tx.device.findFirst({
          where: { id: input.replacesDeviceId, organizationId: auth.organizationId },
          include: DEVICE_INCLUDE,
        });
        if (!replaced) {
          throw validationFailed([
            {
              path: 'replacesDeviceId',
              code: 'invalid_reference',
              message: 'Unknown device to replace',
            },
          ]);
        }
        if (replaced.status === 'REPLACED' && replaced.replacedByDeviceId !== null) {
          throw conflict('DEVICE_ALREADY_REPLACED', 'This device has already been replaced');
        }
      }

      const activeFull = await this.activeFullCount(tx, auth.organizationId);
      const freed =
        replaced && replaced.status === 'ACTIVE' && replaced.accessMode === 'FULL' ? 1 : 0;
      const limitState = await this.entitlements.getSubscriptionState(tx, auth.organizationId);
      const limit = limitState.entitlements['devices.max'];
      if (typeof limit === 'number' && activeFull - freed >= limit) {
        throw paymentRequired('DEVICE_LIMIT_REACHED', 'Plan limit reached', [
          {
            path: 'devices.max',
            code: 'limit_reached',
            message: `Your plan allows ${limit} active devices`,
          },
        ]);
      }

      const now = new Date();
      const deviceId = uuidv7();
      const deviceCode = await this.nextDeviceCode(tx, auth.organizationId, branch.id);
      const seq = await this.changes.nextSeq(tx, auth.organizationId);

      await tx.device.create({
        data: {
          id: deviceId,
          organizationId: auth.organizationId,
          branchId: branch.id,
          installationId: input.installationId,
          deviceCode,
          name: input.name,
          publicKey: publicKey as unknown as Prisma.InputJsonValue,
          platform: input.platform,
          appVersion: input.appVersion,
          status: 'ACTIVE',
          accessMode: 'FULL',
          registeredBy: auth.memberId,
        },
      });
      await tx.deviceSyncState.create({
        data: {
          organizationId: auth.organizationId,
          deviceId,
          lastDeviceSeq: 0n,
          pulledSeq: 0n,
          storageUsageBytes: 0n,
          storageQuotaBytes: 0n,
          pendingCount: 0,
          rejectedCount: 0,
          clockOffsetMs: 0,
          payloadVersion: 1,
          bootstrapStatus: 'PENDING',
          updatedAt: now,
        },
      });
      await this.writeAuthorization(
        tx,
        auth.organizationId,
        deviceId,
        'REGISTERED',
        auth.memberId,
        null,
      );

      const changeEntries: Array<{
        entityType: string;
        entityId: string;
        branchId?: string | null;
        action: 'UPSERT' | 'DELETE';
      }> = [{ entityType: 'device', entityId: deviceId, branchId: branch.id, action: 'UPSERT' }];

      if (replaced) {
        const markReplaced = replaced.status !== 'REVOKED';
        await tx.device.update({
          where: { id: replaced.id },
          data: {
            replacedByDeviceId: deviceId,
            ...(markReplaced ? { status: 'REPLACED' } : {}),
          },
        });
        await this.writeAuthorization(
          tx,
          auth.organizationId,
          replaced.id,
          'REPLACED',
          auth.memberId,
          null,
        );
        changeEntries.push({
          entityType: 'device',
          entityId: replaced.id,
          branchId: replaced.branchId,
          action: 'UPSERT',
        });
      }

      await this.changes.record(tx, auth.organizationId, seq, changeEntries);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'device.register',
        entityType: 'device',
        entityId: deviceId,
        after: {
          deviceCode,
          branchId: branch.id,
          installationId: input.installationId,
          replacedDeviceId: replaced?.id ?? null,
        },
        ip,
      });

      return { deviceId, deviceCode, syncEpoch: head.syncEpoch };
    });
  }

  async list(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.device.findMany({
        where: { organizationId: auth.organizationId },
        include: DEVICE_INCLUDE,
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return { items: page.items.map(toDeviceView), nextCursor: page.nextCursor };
    });
  }

  async rename(auth: AuthContext, id: string, name: string, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const device = await tx.device.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: DEVICE_INCLUDE,
      });
      if (!device) throw notFound('Device not found');
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.device.update({ where: { id }, data: { name } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'device', entityId: id, branchId: device.branchId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'device.rename',
        entityType: 'device',
        entityId: id,
        before: { name: device.name },
        after: { name },
        ip,
      });
      const updated = await tx.device.findUniqueOrThrow({
        where: { id },
        include: DEVICE_INCLUDE,
      });
      return toDeviceView(updated);
    });
  }

  async revoke(auth: AuthContext, id: string, reason: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const device = await tx.device.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!device) throw notFound('Device not found');
      if (device.status !== 'ACTIVE') return; // idempotent; REPLACED and REVOKED stay as they are
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.device.update({
        where: { id },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await this.writeAuthorization(tx, auth.organizationId, id, 'REVOKED', auth.memberId, reason);
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'device', entityId: id, branchId: device.branchId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'device.revoke',
        entityType: 'device',
        entityId: id,
        before: { status: device.status },
        after: { status: 'REVOKED', reason },
        ip,
      });
    });
  }

  async restore(auth: AuthContext, id: string, reason: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const device = await tx.device.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!device) throw notFound('Device not found');
      if (device.status !== 'REVOKED') {
        throw conflict('INVALID_STATE', 'Only a revoked device can be restored');
      }
      const pending = await tx.quarantinedOperation.count({
        where: { organizationId: auth.organizationId, deviceId: id, decision: 'PENDING' },
      });
      if (pending > 0) {
        throw conflict('QUARANTINE_PENDING', 'Decide the quarantined operations before restoring');
      }
      const activeFull = await this.activeFullCount(tx, auth.organizationId);
      const limitState = await this.entitlements.getSubscriptionState(tx, auth.organizationId);
      const limit = limitState.entitlements['devices.max'];
      if (typeof limit === 'number' && activeFull >= limit) {
        throw paymentRequired('DEVICE_LIMIT_REACHED', 'Plan limit reached', [
          {
            path: 'devices.max',
            code: 'limit_reached',
            message: `Your plan allows ${limit} active devices`,
          },
        ]);
      }
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.device.update({
        where: { id },
        data: { status: 'ACTIVE', revokedAt: null, accessMode: 'FULL' },
      });
      await this.writeAuthorization(tx, auth.organizationId, id, 'RESTORED', auth.memberId, reason);
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'device', entityId: id, branchId: device.branchId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'device.restore',
        entityType: 'device',
        entityId: id,
        before: { status: device.status },
        after: { status: 'ACTIVE', reason },
        ip,
      });
    });
  }

  async replace(auth: AuthContext, id: string, newDeviceId: string, ip: string): Promise<void> {
    if (id === newDeviceId) {
      throw validationFailed([
        {
          path: 'newDeviceId',
          code: 'invalid_reference',
          message: 'A device cannot replace itself',
        },
      ]);
    }
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const oldDevice = await tx.device.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!oldDevice) throw notFound('Device not found');
      const newDevice = await tx.device.findFirst({
        where: { id: newDeviceId, organizationId: auth.organizationId },
      });
      if (!newDevice) throw notFound('Replacement device not found');
      if (oldDevice.status === 'REPLACED' && oldDevice.replacedByDeviceId === newDeviceId) {
        return; // idempotent
      }
      if (oldDevice.status === 'REPLACED') {
        throw conflict('DEVICE_ALREADY_REPLACED', 'This device has already been replaced');
      }
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.device.update({
        where: { id },
        data: {
          replacedByDeviceId: newDeviceId,
          // A revoked device stays REVOKED so its work still needs review.
          ...(oldDevice.status === 'ACTIVE' ? { status: 'REPLACED' } : {}),
        },
      });
      await this.writeAuthorization(tx, auth.organizationId, id, 'REPLACED', auth.memberId, null);
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'device', entityId: id, branchId: oldDevice.branchId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'device.replace',
        entityType: 'device',
        entityId: id,
        before: { status: oldDevice.status, replacedByDeviceId: oldDevice.replacedByDeviceId },
        after: {
          status: oldDevice.status === 'ACTIVE' ? 'REPLACED' : oldDevice.status,
          replacedByDeviceId: newDeviceId,
        },
        ip,
      });
    });
  }

  async heartbeat(device: DeviceAuthContext, input: HeartbeatInput) {
    const now = new Date();
    const deviceTime = new Date(input.deviceTime);
    const rawOffset = now.getTime() - deviceTime.getTime();
    const clockOffsetMs = Math.max(-2_147_483_648, Math.min(2_147_483_647, Math.trunc(rawOffset)));
    const tokenData = await this.prisma.tenant(device.organizationId, async (tx) => {
      await tx.device.update({
        where: { id: device.deviceId },
        data: { appVersion: input.appVersion, lastSeenAt: now },
      });
      await tx.deviceSyncState.upsert({
        where: {
          organizationId_deviceId: {
            organizationId: device.organizationId,
            deviceId: device.deviceId,
          },
        },
        create: {
          organizationId: device.organizationId,
          deviceId: device.deviceId,
          lastDeviceSeq: 0n,
          pulledSeq: 0n,
          storageUsageBytes: BigInt(input.storage.usage),
          storageQuotaBytes: BigInt(input.storage.quota),
          pendingCount: input.pendingCount,
          rejectedCount: input.rejectedCount,
          clockOffsetMs,
          payloadVersion: 1,
          bootstrapStatus: 'PENDING',
          updatedAt: now,
        },
        update: {
          storageUsageBytes: BigInt(input.storage.usage),
          storageQuotaBytes: BigInt(input.storage.quota),
          pendingCount: input.pendingCount,
          rejectedCount: input.rejectedCount,
          clockOffsetMs,
          updatedAt: now,
        },
      });
      return this.entitlements.entitlementTokenData(tx, device.organizationId);
    });
    const entitlementToken = await this.tokens.signEntitlementToken({
      organizationId: device.organizationId,
      plan: tokenData.plan,
      entitlements: tokenData.entitlements,
      validUntil: tokenData.validUntil,
    });
    return { serverTime: now, entitlementToken };
  }
}
