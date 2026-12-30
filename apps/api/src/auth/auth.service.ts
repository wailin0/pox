import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  DEFAULT_DISCOUNT_LIMIT_BP,
  SYSTEM_ROLES,
  SYSTEM_ROLE_PERMISSIONS,
  defaultDiscountLimitForRole,
  type SystemRole,
} from '@pos/domain';
import { PrismaService } from '../prisma/prisma.service.js';
import { TokenService } from './token.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import {
  EntitlementsService,
  TRIAL_DAYS,
  toInputJson,
} from '../entitlements/entitlements.service.js';
import { hashSecret, randomToken, sha256Hex, verifySecret } from '../common/crypto.js';
import { ApiError, conflict, forbidden, unauthenticated } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { serializeBranch, serializeOrganization, serializeUser } from '../common/serializers.js';
import { AppConfigToken } from '../config.provider.js';
import type { AppConfig } from '../config.js';

export interface MembershipView {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly memberId: string;
  readonly status: string;
}

export interface SessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
}

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const RESET_TOKEN_MINUTES = 60;

function userLookupWhere(identifier: string): Prisma.UserWhereInput {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) {
    return { email: trimmed.toLowerCase() };
  }
  return { OR: [{ email: trimmed.toLowerCase() }, { phone: trimmed }] };
}

@Injectable()
export class AuthService {
  private readonly refreshDays: number;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AppConfigToken) config: AppConfig,
  ) {
    this.refreshDays = config.refreshTokenTtlDays;
  }

  private async createSession(
    tx: Prisma.TransactionClient,
    userId: string,
    familyId?: string,
  ): Promise<SessionTokens & { familyId: string }> {
    const refreshToken = randomToken();
    const family = familyId ?? uuidv7();
    const refreshExpiresAt = new Date(Date.now() + this.refreshDays * 24 * 60 * 60 * 1000);
    await tx.userSession.create({
      data: {
        id: uuidv7(),
        userId,
        refreshTokenHash: sha256Hex(refreshToken),
        familyId: family,
        expiresAt: refreshExpiresAt,
      },
    });
    return { accessToken: '', refreshToken, refreshExpiresAt, familyId: family };
  }

  /** Finds active memberships for a user; called before an organization context exists. */
  private async membershipsForUser(
    userId: string,
  ): Promise<Array<MembershipView & { createdAt: Date }>> {
    return this.prisma.platform(async (tx) => {
      const members = await tx.organizationMember.findMany({
        where: { userId, status: 'ACTIVE', deletedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const organizations = await tx.organization.findMany({
        where: { id: { in: members.map((m) => m.organizationId) } },
      });
      const byId = new Map(organizations.map((org) => [org.id, org]));
      return members.map((member) => ({
        organizationId: member.organizationId,
        organizationName: byId.get(member.organizationId)?.name ?? '',
        memberId: member.id,
        status: member.status,
        createdAt: member.createdAt,
      }));
    });
  }

  private stripMemberships(
    memberships: ReadonlyArray<MembershipView & { createdAt?: Date }>,
  ): MembershipView[] {
    return memberships.map((m) => ({
      organizationId: m.organizationId,
      organizationName: m.organizationName,
      memberId: m.memberId,
      status: m.status,
    }));
  }

  async register(input: {
    name: string;
    email: string;
    phone?: string | undefined;
    password: string;
    organizationName: string;
    branchName: string;
    branchCode: string;
    pin: string;
  }): Promise<{
    user: ReturnType<typeof serializeUser>;
    organization: ReturnType<typeof serializeOrganization>;
    branch: ReturnType<typeof serializeBranch>;
    tokens: SessionTokens;
  }> {
    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: input.email }, ...(input.phone ? [{ phone: input.phone }] : [])],
      },
    });
    if (existing) throw conflict('ACCOUNT_EXISTS', 'An account already exists');

    const [passwordHash, pinVerifier] = await Promise.all([
      hashSecret(input.password),
      hashSecret(input.pin),
    ]);
    const ids = {
      userId: uuidv7(),
      organizationId: uuidv7(),
      branchId: uuidv7(),
      memberId: uuidv7(),
    };
    const now = new Date();

    try {
      return await this.prisma.tenant(ids.organizationId, async (tx) => {
        const user = await tx.user.create({
          data: {
            id: ids.userId,
            email: input.email,
            phone: input.phone ?? null,
            passwordHash,
            name: input.name,
            locale: 'my',
            status: 'ACTIVE',
            updatedAt: now,
          },
        });
        const organization = await tx.organization.create({
          data: {
            id: ids.organizationId,
            name: input.organizationName,
            status: 'ACTIVE',
            updatedAt: now,
          },
        });
        await this.changes.createHead(tx, ids.organizationId);
        const seq = await this.changes.nextSeq(tx, ids.organizationId);

        const branch = await tx.branch.create({
          data: {
            id: ids.branchId,
            organizationId: ids.organizationId,
            code: input.branchCode,
            name: input.branchName,
            timeZone: 'Asia/Yangon',
            isActive: true,
            lastSeq: seq,
            updatedAt: now,
          },
        });
        const member = await tx.organizationMember.create({
          data: {
            id: ids.memberId,
            organizationId: ids.organizationId,
            userId: ids.userId,
            displayName: input.name,
            pinVerifier,
            status: 'ACTIVE',
            permissionsVersion: 1,
            lastSeq: seq,
            updatedAt: now,
          },
        });

        const permissions = await tx.permission.findMany();
        const permissionIdByCode = new Map(permissions.map((p) => [p.code, p.id]));
        const changeEntries: Array<{
          entityType: string;
          entityId: string;
          branchId?: string | null;
          action: 'UPSERT' | 'DELETE';
        }> = [
          { entityType: 'organization', entityId: ids.organizationId, action: 'UPSERT' },
          {
            entityType: 'branch',
            entityId: ids.branchId,
            branchId: ids.branchId,
            action: 'UPSERT',
          },
          { entityType: 'member', entityId: ids.memberId, action: 'UPSERT' },
        ];
        let ownerRoleId: string | null = null;
        for (const roleName of SYSTEM_ROLES) {
          const roleId = uuidv7();
          if (roleName === 'OWNER') ownerRoleId = roleId;
          await tx.role.create({
            data: {
              id: roleId,
              organizationId: ids.organizationId,
              name: roleName,
              isSystem: true,
              lastSeq: seq,
              createdBy: ids.memberId,
              updatedBy: ids.memberId,
              updatedAt: now,
            },
          });
          const grants = SYSTEM_ROLE_PERMISSIONS[roleName as SystemRole];
          const rows = grants
            .map((code) => permissionIdByCode.get(code))
            .filter((id): id is string => id !== undefined)
            .map((permissionId) => ({
              organizationId: ids.organizationId,
              roleId,
              permissionId,
            }));
          if (rows.length > 0) {
            await tx.rolePermission.createMany({ data: rows });
          }
          changeEntries.push({ entityType: 'role', entityId: roleId, action: 'UPSERT' });

          const limitValue =
            DEFAULT_DISCOUNT_LIMIT_BP[roleName as SystemRole] ??
            defaultDiscountLimitForRole(roleName);
          const settingId = uuidv7();
          await tx.organizationSetting.create({
            data: {
              id: settingId,
              organizationId: ids.organizationId,
              key: `sales.discountLimit.${roleId}`,
              value: toInputJson(limitValue),
              version: 1,
              lastSeq: seq,
              createdBy: ids.memberId,
              updatedBy: ids.memberId,
              updatedAt: now,
            },
          });
          changeEntries.push({ entityType: 'setting', entityId: settingId, action: 'UPSERT' });
        }
        if (!ownerRoleId) throw new Error('OWNER role was not seeded');
        await tx.userRole.create({
          data: {
            id: uuidv7(),
            organizationId: ids.organizationId,
            memberId: ids.memberId,
            roleId: ownerRoleId,
            branchId: null,
          },
        });

        const proPlan = await tx.subscriptionPlan.findUniqueOrThrow({ where: { code: 'PRO' } });
        const trialEnd = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
        await tx.subscription.create({
          data: {
            id: uuidv7(),
            organizationId: ids.organizationId,
            planId: proPlan.id,
            status: 'TRIALING',
            currentPeriodStart: now,
            currentPeriodEnd: trialEnd,
            trialEndsAt: trialEnd,
            cancelAtPeriodEnd: false,
          },
        });

        await this.changes.record(tx, ids.organizationId, seq, changeEntries);
        await this.audit.log(tx, {
          organizationId: ids.organizationId,
          actorType: 'USER',
          actorId: ids.userId,
          action: 'auth.register',
          entityType: 'organization',
          entityId: ids.organizationId,
        });

        const session = await this.createSession(tx, ids.userId);
        const accessToken = await this.tokens.signUserAccessToken({
          userId: ids.userId,
          organizationId: ids.organizationId,
          memberId: member.id,
        });

        return {
          user: serializeUser(user),
          organization: serializeOrganization(organization),
          branch: serializeBranch(branch),
          tokens: {
            accessToken,
            refreshToken: session.refreshToken,
            refreshExpiresAt: session.refreshExpiresAt,
          },
        };
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw conflict('ACCOUNT_EXISTS', 'An account already exists');
      }
      throw error;
    }
  }

  async login(
    input: { identifier: string; password: string },
    ip: string,
  ): Promise<{
    accessToken: string;
    user: ReturnType<typeof serializeUser>;
    memberships: MembershipView[];
    tokens: SessionTokens;
  }> {
    const user = await this.prisma.user.findFirst({ where: userLookupWhere(input.identifier) });
    if (!user || !user.passwordHash) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
    }
    const now = new Date();
    if (user.status !== 'ACTIVE') {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
    }
    if (user.lockedUntil && user.lockedUntil > now) {
      throw new ApiError(423, 'LOCKED', 'Account is temporarily locked');
    }
    const ok = await verifySecret(user.passwordHash, input.password);
    const memberships = await this.membershipsForUser(user.id);
    if (!ok) {
      const failed = user.failedLoginCount + 1;
      const lockedUntil =
        failed >= MAX_FAILED_LOGINS ? new Date(now.getTime() + LOCK_MINUTES * 60 * 1000) : null;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: failed, lockedUntil, updatedAt: now },
      });
      const first = memberships[0];
      if (first) {
        await this.prisma.tenant(first.organizationId, async (tx) => {
          await this.audit.log(tx, {
            organizationId: first.organizationId,
            actorType: 'USER',
            actorId: user.id,
            action: 'auth.login_failed',
            entityType: 'user',
            entityId: user.id,
            ip,
          });
        });
      }
      if (lockedUntil) throw new ApiError(423, 'LOCKED', 'Account is temporarily locked');
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
    }
    const first = memberships[0];
    if (!first) throw forbidden('No active organization membership');

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, updatedAt: now },
    });

    const session = await this.prisma.tenant(first.organizationId, async (tx) => {
      const created = await this.createSession(tx, user.id);
      await this.audit.log(tx, {
        organizationId: first.organizationId,
        actorType: 'USER',
        actorId: user.id,
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        ip,
      });
      return created;
    });
    const accessToken = await this.tokens.signUserAccessToken({
      userId: user.id,
      organizationId: first.organizationId,
      memberId: first.memberId,
    });
    return {
      accessToken,
      user: serializeUser(user),
      memberships: this.stripMemberships(memberships),
      tokens: {
        accessToken,
        refreshToken: session.refreshToken,
        refreshExpiresAt: session.refreshExpiresAt,
      },
    };
  }

  async refresh(refreshToken: string | undefined): Promise<{
    accessToken: string;
    tokens: SessionTokens;
  }> {
    if (!refreshToken) throw unauthenticated('Missing refresh token');
    const tokenHash = sha256Hex(refreshToken);
    const session = await this.prisma.userSession.findUnique({
      where: { refreshTokenHash: tokenHash },
    });
    if (!session) throw unauthenticated('Invalid refresh token');
    const now = new Date();
    if (session.rotatedAt !== null) {
      // Reuse of an already rotated token: revoke the whole family.
      await this.prisma.userSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      throw new ApiError(401, 'REFRESH_REUSED', 'Refresh token reuse detected');
    }
    if (session.revokedAt !== null || session.expiresAt <= now) {
      throw unauthenticated('Refresh token is no longer valid');
    }
    const user = await this.prisma.user.findUnique({ where: { id: session.userId } });
    if (!user || user.status !== 'ACTIVE') throw unauthenticated('Account is not active');
    const memberships = await this.membershipsForUser(user.id);
    const first = memberships[0];
    if (!first) throw forbidden('No active organization membership');

    const rotated = await this.prisma.tenant(first.organizationId, async (tx) => {
      const updated = await tx.userSession.updateMany({
        where: { id: session.id, rotatedAt: null, revokedAt: null },
        data: { rotatedAt: now },
      });
      if (updated.count !== 1) {
        throw new ApiError(401, 'REFRESH_REUSED', 'Refresh token reuse detected');
      }
      return this.createSession(tx, user.id, session.familyId);
    });
    const accessToken = await this.tokens.signUserAccessToken({
      userId: user.id,
      organizationId: first.organizationId,
      memberId: first.memberId,
    });
    return {
      accessToken,
      tokens: {
        accessToken,
        refreshToken: rotated.refreshToken,
        refreshExpiresAt: rotated.refreshExpiresAt,
      },
    };
  }

  async logout(userId: string, refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    await this.prisma.userSession.updateMany({
      where: { userId, refreshTokenHash: sha256Hex(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Returns the raw reset token for delivery (never logged); controller response is empty 202. */
  async requestPasswordReset(identifier: string): Promise<string | null> {
    const user = await this.prisma.user.findFirst({ where: userLookupWhere(identifier) });
    if (!user || user.status !== 'ACTIVE') return null;
    const token = randomToken();
    await this.prisma.passwordResetToken.create({
      data: {
        id: uuidv7(),
        userId: user.id,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60 * 1000),
      },
    });
    return token;
  }

  async resetPassword(token: string, password: string, ip: string): Promise<void> {
    const tokenHash = sha256Hex(token);
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    const now = new Date();
    if (!row || row.usedAt !== null || row.expiresAt <= now) {
      throw new ApiError(410, 'TOKEN_EXPIRED', 'Reset token is invalid or expired');
    }
    const user = await this.prisma.user.findUnique({ where: { id: row.userId } });
    if (!user) throw new ApiError(410, 'TOKEN_EXPIRED', 'Reset token is invalid or expired');
    const passwordHash = await hashSecret(password);
    const consumed = await this.prisma.passwordResetToken.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: now },
    });
    if (consumed.count !== 1)
      throw new ApiError(410, 'TOKEN_EXPIRED', 'Reset token is invalid or expired');
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, failedLoginCount: 0, lockedUntil: null, updatedAt: now },
    });
    await this.prisma.userSession.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now },
    });
    const memberships = await this.membershipsForUser(user.id);
    const first = memberships[0];
    if (first) {
      await this.prisma.tenant(first.organizationId, async (tx) => {
        await this.audit.log(tx, {
          organizationId: first.organizationId,
          actorType: 'USER',
          actorId: user.id,
          action: 'auth.password_reset',
          entityType: 'user',
          entityId: user.id,
          ip,
        });
      });
    }
  }

  async acceptInvitation(
    input: { token: string; name: string; password: string; pin: string },
    ip: string,
  ): Promise<{
    user: ReturnType<typeof serializeUser>;
    organization: ReturnType<typeof serializeOrganization>;
    memberId: string;
    tokens: SessionTokens;
  }> {
    const tokenHash = sha256Hex(input.token);
    const found = await this.prisma.platform(async (tx) => {
      return tx.staffInvitation.findFirst({ where: { tokenHash } });
    });
    const now = new Date();
    if (!found || found.acceptedAt !== null || found.expiresAt <= now) {
      throw new ApiError(410, 'INVITATION_EXPIRED', 'Invitation is invalid or expired');
    }
    const [passwordHash, pinVerifier] = await Promise.all([
      hashSecret(input.password),
      hashSecret(input.pin),
    ]);
    const organizationId = found.organizationId;
    const invitationId = found.id;
    const email = found.emailOrPhone.includes('@') ? found.emailOrPhone.toLowerCase() : null;
    const phone = email === null ? found.emailOrPhone : null;

    return this.prisma.tenant(organizationId, async (tx) => {
      // Serialize against a second concurrent acceptance of the same invitation.
      await this.changes.lockHead(tx, organizationId);
      const invitation = await tx.staffInvitation.findFirst({
        where: { id: invitationId, organizationId },
      });
      if (!invitation || invitation.acceptedAt !== null || invitation.expiresAt <= now) {
        throw new ApiError(410, 'INVITATION_EXPIRED', 'Invitation is invalid or expired');
      }
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
      });
      const existingMember = await tx.organizationMember.findFirst({
        where: { organizationId, deletedAt: null, user: email ? { email } : { phone } },
      });
      if (existingMember && existingMember.status !== 'REMOVED') {
        throw conflict('ALREADY_MEMBER', 'This person is already a member of the organization');
      }
      const activeCount = await tx.organizationMember.count({
        where: { organizationId, status: { in: ['ACTIVE', 'SUSPENDED'] }, deletedAt: null },
      });
      await this.entitlements.requireLimit(
        tx,
        organizationId,
        'staff.max',
        activeCount,
        'LIMIT_REACHED',
      );

      let user = await tx.user.findFirst({ where: email ? { email } : { phone } });
      if (user) {
        user = await tx.user.update({
          where: { id: user.id },
          data: { passwordHash, name: input.name, status: 'ACTIVE', updatedAt: now },
        });
      } else {
        user = await tx.user.create({
          data: {
            id: uuidv7(),
            email,
            phone,
            passwordHash,
            name: input.name,
            locale: organization.defaultLocale,
            status: 'ACTIVE',
            updatedAt: now,
          },
        });
      }
      const seq = await this.changes.nextSeq(tx, organizationId);
      let memberId: string;
      if (existingMember) {
        await tx.organizationMember.update({
          where: { id: existingMember.id },
          data: {
            displayName: input.name,
            pinVerifier,
            status: 'ACTIVE',
            deletedAt: null,
            version: { increment: 1 },
            permissionsVersion: { increment: 1 },
            lastSeq: seq,
            updatedAt: now,
          },
        });
        await tx.userRole.deleteMany({ where: { organizationId, memberId: existingMember.id } });
        memberId = existingMember.id;
      } else {
        memberId = uuidv7();
        await tx.organizationMember.create({
          data: {
            id: memberId,
            organizationId,
            userId: user.id,
            displayName: input.name,
            pinVerifier,
            status: 'ACTIVE',
            permissionsVersion: 1,
            lastSeq: seq,
            updatedAt: now,
          },
        });
      }
      await tx.userRole.create({
        data: {
          id: uuidv7(),
          organizationId,
          memberId,
          roleId: invitation.roleId,
          branchId: invitation.branchId,
        },
      });
      await tx.staffInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: now },
      });
      await this.changes.record(tx, organizationId, seq, [
        { entityType: 'member', entityId: memberId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId,
        actorType: 'USER',
        actorId: user.id,
        action: 'staff.invitation_accept',
        entityType: 'member',
        entityId: memberId,
        ip,
      });
      const session = await this.createSession(tx, user.id);
      const accessToken = await this.tokens.signUserAccessToken({
        userId: user.id,
        organizationId,
        memberId,
      });
      return {
        user: serializeUser(user),
        organization: serializeOrganization(organization),
        memberId,
        tokens: {
          accessToken,
          refreshToken: session.refreshToken,
          refreshExpiresAt: session.refreshExpiresAt,
        },
      };
    });
  }
}
