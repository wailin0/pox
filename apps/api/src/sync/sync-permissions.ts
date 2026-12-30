import type { Prisma } from '@prisma/client';
import {
  DEFAULT_DISCOUNT_LIMIT_BP,
  defaultDiscountLimitForRole,
  effectiveDiscountLimitBp,
  type PermissionCode,
} from '@pos/domain';

export interface MemberBranchAccess {
  readonly exists: boolean;
  readonly active: boolean;
  readonly assignedToBranch: boolean;
  readonly roleIds: readonly string[];
  readonly permissions: ReadonlySet<string>;
  readonly discountLimitBp: number;
}

/**
 * Loads a member's current grants and discount limit for a specific branch
 * (SECURITY.md §3.2–§3.3). Used by sync handlers on the server.
 */
export async function loadMemberBranchAccess(
  tx: Prisma.TransactionClient,
  organizationId: string,
  memberId: string,
  branchId: string,
): Promise<MemberBranchAccess> {
  const member = await tx.organizationMember.findFirst({
    where: { id: memberId, organizationId },
    include: {
      userRoles: {
        include: {
          role: {
            include: {
              rolePermissions: { include: { permission: true } },
            },
          },
        },
      },
    },
  });

  if (!member) {
    return {
      exists: false,
      active: false,
      assignedToBranch: false,
      roleIds: [],
      permissions: new Set(),
      discountLimitBp: 0,
    };
  }

  const active = member.deletedAt === null && member.status === 'ACTIVE';
  const branchRoles = member.userRoles.filter(
    (ur) => ur.role.deletedAt === null && (ur.branchId === null || ur.branchId === branchId),
  );
  const assignedToBranch = branchRoles.length > 0;
  const permissions = new Set<string>();
  const roleIds: string[] = [];
  const defaultLimitByRole: Record<string, number> = {};

  for (const ur of branchRoles) {
    roleIds.push(ur.roleId);
    for (const rp of ur.role.rolePermissions) {
      permissions.add(rp.permission.code);
    }
    defaultLimitByRole[ur.roleId] = ur.role.isSystem
      ? (DEFAULT_DISCOUNT_LIMIT_BP[ur.role.name as keyof typeof DEFAULT_DISCOUNT_LIMIT_BP] ??
        defaultDiscountLimitForRole(ur.role.name))
      : 0;
  }

  if (roleIds.length === 0) {
    return {
      exists: true,
      active,
      assignedToBranch,
      roleIds,
      permissions,
      discountLimitBp: 0,
    };
  }

  const settingKeys = roleIds.map((id) => `sales.discountLimit.${id}`);
  const settings = await tx.organizationSetting.findMany({
    where: { organizationId, deletedAt: null, key: { in: settingKeys } },
  });
  const limitByRole: Record<string, number> = { ...defaultLimitByRole };
  for (const setting of settings) {
    const roleId = setting.key.slice('sales.discountLimit.'.length);
    if (typeof setting.value === 'number' && Number.isInteger(setting.value)) {
      limitByRole[roleId] = setting.value;
    }
  }

  const discountLimitBp = active ? effectiveDiscountLimitBp(roleIds, limitByRole) : 0;

  return {
    exists: true,
    active,
    assignedToBranch,
    roleIds,
    permissions: active ? permissions : new Set(),
    discountLimitBp,
  };
}

export function memberHasPermission(access: MemberBranchAccess, required: PermissionCode): boolean {
  return access.active && access.assignedToBranch && access.permissions.has(required);
}

/**
 * Checks whether either the actor or an explicit supervisor approver holds all
 * required permissions for the branch.
 */
export async function hasPermissionWithApprover(
  tx: Prisma.TransactionClient,
  organizationId: string,
  branchId: string,
  actorAccess: MemberBranchAccess,
  required: readonly PermissionCode[],
  approverMemberId?: string | null,
): Promise<boolean> {
  if (required.every((code) => memberHasPermission(actorAccess, code))) {
    return true;
  }
  if (!approverMemberId) return false;
  const approver = await loadMemberBranchAccess(tx, organizationId, approverMemberId, branchId);
  return required.every((code) => memberHasPermission(approver, code));
}
