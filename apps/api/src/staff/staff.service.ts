import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { serializeMember } from '../common/serializers.js';
import { uuidv7 } from '../common/ids.js';
import { hashSecret, randomToken, sha256Hex } from '../common/crypto.js';
import { assertBranchAllowed } from '../common/access.js';
import type {
  InvitationCreateInput,
  StaffCreateInput,
  StaffPatchInput,
} from '../common/request-schemas.js';
import type { AuthContext } from '../auth/auth.types.js';
import { AppConfigToken } from '../config.provider.js';
import type { AppConfig } from '../config.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const MEMBER_INCLUDE = {
  user: true,
  userRoles: {
    include: {
      role: {
        include: {
          rolePermissions: { include: { permission: true } },
        },
      },
    },
  },
} satisfies Prisma.OrganizationMemberInclude;

type MemberWithRelations = Prisma.OrganizationMemberGetPayload<{
  include: typeof MEMBER_INCLUDE;
}>;

const ROLE_WITH_PERMISSIONS = {
  rolePermissions: { include: { permission: true } },
} satisfies Prisma.RoleInclude;

type RoleWithPermissions = Prisma.RoleGetPayload<{ include: typeof ROLE_WITH_PERMISSIONS }>;

function permissionCodes(role: RoleWithPermissions): string[] {
  return role.rolePermissions.map((rp) => rp.permission.code);
}

function assertCanGrant(auth: AuthContext, codes: readonly string[]): void {
  for (const code of codes) {
    if (!auth.permissions.has(code)) {
      throw forbidden(`Cannot grant a permission you do not hold: ${code}`);
    }
  }
}

function toMemberView(member: MemberWithRelations) {
  const activeRoles = member.userRoles.filter((ur) => ur.role.deletedAt === null);
  const permissions = new Set<string>();
  for (const assignment of activeRoles) {
    for (const rp of assignment.role.rolePermissions) {
      permissions.add(rp.permission.code);
    }
  }
  return serializeMember(
    member,
    member.user,
    activeRoles.map((ur) => ({ roleId: ur.roleId, branchId: ur.branchId })),
    [...permissions],
  );
}

function isOwnerRole(role: { isSystem: boolean; name: string }): boolean {
  return role.isSystem && role.name === 'OWNER';
}

@Injectable()
export class StaffService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Inject(AppConfigToken) private readonly config: AppConfig,
  ) {}

  async list(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.organizationMember.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        include: MEMBER_INCLUDE,
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return { items: page.items.map(toMemberView), nextCursor: page.nextCursor };
    });
  }

  private async validateRole(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    roleId: string,
  ): Promise<RoleWithPermissions> {
    const role = await tx.role.findFirst({
      where: { id: roleId, organizationId: auth.organizationId, deletedAt: null },
      include: ROLE_WITH_PERMISSIONS,
    });
    if (!role) {
      throw validationFailed([
        { path: 'roleId', code: 'invalid_reference', message: 'Unknown role' },
      ]);
    }
    assertCanGrant(auth, permissionCodes(role));
    return role;
  }

  private async validateBranch(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    branchId: string,
    field = 'branchId',
  ): Promise<void> {
    const branch = await tx.branch.findFirst({
      where: { id: branchId, organizationId: auth.organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!branch) {
      throw validationFailed([
        { path: field, code: 'invalid_reference', message: 'Unknown branch' },
      ]);
    }
    assertBranchAllowed(auth, branch.id);
  }

  private async activeOwnerCount(
    tx: Prisma.TransactionClient,
    organizationId: string,
    excludeMemberId?: string,
  ): Promise<number> {
    return tx.organizationMember.count({
      where: {
        organizationId,
        deletedAt: null,
        status: 'ACTIVE',
        ...(excludeMemberId ? { id: { not: excludeMemberId } } : {}),
        userRoles: {
          some: { role: { isSystem: true, name: 'OWNER', deletedAt: null } },
        },
      },
    });
  }

  private async pendingInvitationCount(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<number> {
    return tx.staffInvitation.count({
      where: {
        organizationId,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
  }

  async create(auth: AuthContext, input: StaffCreateInput, ip: string) {
    const pinVerifier = await hashSecret(input.pin);
    const memberId = uuidv7();
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const role = await this.validateRole(tx, auth, input.roleId);
      if (input.branchId) await this.validateBranch(tx, auth, input.branchId);
      const activeCount = await tx.organizationMember.count({
        where: {
          organizationId: auth.organizationId,
          status: { in: ['ACTIVE', 'SUSPENDED'] },
          deletedAt: null,
        },
      });
      await this.entitlements.requireLimit(
        tx,
        auth.organizationId,
        'staff.max',
        activeCount,
        'LIMIT_REACHED',
      );
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: auth.organizationId },
      });
      const now = new Date();
      const userId = uuidv7();
      await tx.user.create({
        data: {
          id: userId,
          name: input.displayName,
          locale: organization.defaultLocale,
          status: 'ACTIVE',
          updatedAt: now,
        },
      });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.organizationMember.create({
        data: {
          id: memberId,
          organizationId: auth.organizationId,
          userId,
          displayName: input.displayName,
          pinVerifier,
          status: 'ACTIVE',
          permissionsVersion: 1,
          lastSeq: seq,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      await tx.userRole.create({
        data: {
          id: uuidv7(),
          organizationId: auth.organizationId,
          memberId,
          roleId: role.id,
          branchId: input.branchId ?? null,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'member', entityId: memberId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'staff.create',
        entityType: 'member',
        entityId: memberId,
        after: {
          displayName: input.displayName,
          roles: [{ roleId: role.id, branchId: input.branchId ?? null }],
        },
        ip,
      });
      const created = await tx.organizationMember.findUniqueOrThrow({
        where: { id: memberId },
        include: MEMBER_INCLUDE,
      });
      return toMemberView(created);
    });
  }

  async invite(auth: AuthContext, input: InvitationCreateInput, ip: string) {
    const isEmail = input.emailOrPhone.includes('@');
    const emailOrPhone = isEmail ? input.emailOrPhone.toLowerCase() : input.emailOrPhone;
    const token = randomToken();
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      await this.validateRole(tx, auth, input.roleId);
      if (input.branchId) await this.validateBranch(tx, auth, input.branchId);
      const existingUser = await tx.user.findFirst({
        where: isEmail ? { email: emailOrPhone } : { phone: emailOrPhone },
      });
      if (existingUser) {
        const member = await tx.organizationMember.findFirst({
          where: {
            organizationId: auth.organizationId,
            userId: existingUser.id,
            deletedAt: null,
            status: { in: ['ACTIVE', 'SUSPENDED'] },
          },
        });
        if (member) throw conflict('ALREADY_MEMBER', 'This person is already a member');
      }
      const now = new Date();
      const pending = await tx.staffInvitation.findFirst({
        where: {
          organizationId: auth.organizationId,
          emailOrPhone,
          acceptedAt: null,
          expiresAt: { gt: now },
        },
      });
      if (pending) throw conflict('ALREADY_MEMBER', 'This person already has a pending invitation');
      const staffCount =
        (await tx.organizationMember.count({
          where: {
            organizationId: auth.organizationId,
            status: { in: ['ACTIVE', 'SUSPENDED'] },
            deletedAt: null,
          },
        })) + (await this.pendingInvitationCount(tx, auth.organizationId));
      await this.entitlements.requireLimit(
        tx,
        auth.organizationId,
        'staff.max',
        staffCount,
        'LIMIT_REACHED',
      );
      const id = uuidv7();
      const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);
      await tx.staffInvitation.create({
        data: {
          id,
          organizationId: auth.organizationId,
          emailOrPhone,
          roleId: input.roleId,
          branchId: input.branchId ?? null,
          tokenHash: sha256Hex(token),
          expiresAt,
        },
      });
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'staff.invite',
        entityType: 'staff_invitation',
        entityId: id,
        after: { roleId: input.roleId, branchId: input.branchId ?? null },
        ip,
      });
      return {
        id,
        emailOrPhone,
        roleId: input.roleId,
        branchId: input.branchId ?? null,
        expiresAt,
        ...(this.config.exposeDevTokens ? { token } : {}),
      };
    });
  }

  async update(auth: AuthContext, id: string, input: StaffPatchInput, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const member = await tx.organizationMember.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
        include: MEMBER_INCLUDE,
      });
      if (!member) throw notFound('Staff member not found');
      if (member.version !== input.version) {
        throw conflict('VERSION_CONFLICT', 'The staff member was changed by someone else');
      }

      const activeAssignments = member.userRoles.filter((ur) => ur.role.deletedAt === null);
      const beforeIsOwner = activeAssignments.some((ur) => isOwnerRole(ur.role));
      const beforeActiveOwner = member.status === 'ACTIVE' && beforeIsOwner;

      let newAssignments: Array<{ roleId: string; branchId: string | null }> | undefined;
      let afterIsOwner = beforeIsOwner;
      if (input.roles !== undefined) {
        newAssignments = [];
        const seen = new Set<string>();
        const roles = new Map<string, RoleWithPermissions>();
        for (const assignment of input.roles) {
          const key = `${assignment.roleId}:${assignment.branchId ?? ''}`;
          if (seen.has(key)) continue;
          seen.add(key);
          let role = roles.get(assignment.roleId);
          if (!role) {
            role = await this.validateRole(tx, auth, assignment.roleId);
            roles.set(role.id, role);
          }
          if (assignment.branchId) await this.validateBranch(tx, auth, assignment.branchId);
          newAssignments.push({ roleId: assignment.roleId, branchId: assignment.branchId ?? null });
        }
        afterIsOwner = [...roles.values()].some((role) => isOwnerRole(role));
      }
      const afterStatus = input.status ?? member.status;
      const afterActiveOwner = afterStatus === 'ACTIVE' && afterIsOwner;
      if (beforeActiveOwner && !afterActiveOwner) {
        const others = await this.activeOwnerCount(tx, auth.organizationId, member.id);
        if (others === 0) {
          throw conflict('LAST_OWNER', 'The organization must keep at least one active owner');
        }
      }

      const now = new Date();
      const updated = await tx.organizationMember.updateMany({
        where: { id, organizationId: auth.organizationId, version: input.version },
        data: {
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          version: { increment: 1 },
          ...(input.roles !== undefined || input.status !== undefined
            ? { permissionsVersion: { increment: 1 } }
            : {}),
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw conflict('VERSION_CONFLICT', 'The staff member was changed by someone else');
      }
      if (newAssignments) {
        await tx.userRole.deleteMany({
          where: { organizationId: auth.organizationId, memberId: id },
        });
        if (newAssignments.length > 0) {
          await tx.userRole.createMany({
            data: newAssignments.map((assignment) => ({
              id: uuidv7(),
              organizationId: auth.organizationId,
              memberId: id,
              roleId: assignment.roleId,
              branchId: assignment.branchId,
            })),
          });
        }
      }
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.organizationMember.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'member', entityId: id, action: 'UPSERT' },
      ]);
      const after = await tx.organizationMember.findUniqueOrThrow({
        where: { id },
        include: MEMBER_INCLUDE,
      });
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'staff.update',
        entityType: 'member',
        entityId: id,
        before: {
          displayName: member.displayName,
          status: member.status,
          roles: activeAssignments.map((ur) => ({ roleId: ur.roleId, branchId: ur.branchId })),
        },
        after: {
          displayName: after.displayName,
          status: after.status,
          roles: after.userRoles.map((ur) => ({ roleId: ur.roleId, branchId: ur.branchId })),
        },
        ip,
      });
      return toMemberView(after);
    });
  }

  async setPin(auth: AuthContext, id: string, pin: string, ip: string): Promise<void> {
    if (auth.memberId !== id && !auth.permissions.has('staff.manage')) {
      throw forbidden('You can only change your own PIN');
    }
    const pinVerifier = await hashSecret(pin);
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const member = await tx.organizationMember.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!member) throw notFound('Staff member not found');
      const now = new Date();
      await tx.organizationMember.update({
        where: { id },
        data: {
          pinVerifier,
          version: { increment: 1 },
          permissionsVersion: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.organizationMember.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'member', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'staff.pin_change',
        entityType: 'member',
        entityId: id,
        ip,
      });
    });
  }

  async remove(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const member = await tx.organizationMember.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: MEMBER_INCLUDE,
      });
      if (!member) throw notFound('Staff member not found');
      if (member.deletedAt !== null) return;
      const isOwner = member.userRoles.some(
        (ur) => ur.role.deletedAt === null && isOwnerRole(ur.role),
      );
      if (member.status === 'ACTIVE' && isOwner) {
        const others = await this.activeOwnerCount(tx, auth.organizationId, member.id);
        if (others === 0) {
          throw conflict('LAST_OWNER', 'The organization must keep at least one active owner');
        }
      }
      const now = new Date();
      await tx.organizationMember.update({
        where: { id },
        data: {
          status: 'REMOVED',
          deletedAt: now,
          version: { increment: 1 },
          permissionsVersion: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
        },
      });
      await tx.userRole.deleteMany({
        where: { organizationId: auth.organizationId, memberId: id },
      });
      // Revoke refresh sessions of the removed user so nothing can be renewed.
      await tx.userSession.updateMany({
        where: { userId: member.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.organizationMember.update({ where: { id }, data: { lastSeq: seq } });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'member', entityId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'staff.remove',
        entityType: 'member',
        entityId: id,
        before: { displayName: member.displayName, status: member.status },
        ip,
      });
    });
  }
}
