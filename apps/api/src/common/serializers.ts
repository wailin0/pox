import type {
  Branch,
  BranchSetting,
  Device,
  DeviceSyncState,
  Organization,
  OrganizationMember,
  OrganizationSetting,
  Permission,
  Role,
  TaxRate,
  Unit,
  User,
  UserRole,
} from '@prisma/client';

/** Wire DTOs follow API_SPECIFICATION §1.2: camelCase, never organizationId or secrets. */

export function serializeUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    name: user.name,
    locale: user.locale,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export function serializeOrganization(org: Organization) {
  return {
    id: org.id,
    name: org.name,
    currencyCode: org.currencyCode,
    currencyExponent: org.currencyExponent,
    defaultLocale: org.defaultLocale,
    status: org.status,
    version: org.version,
    createdAt: org.createdAt,
    updatedAt: org.updatedAt,
  };
}

export function serializeBranch(branch: Branch) {
  return {
    id: branch.id,
    code: branch.code,
    name: branch.name,
    address: branch.address,
    phone: branch.phone,
    timeZone: branch.timeZone,
    isActive: branch.isActive,
    version: branch.version,
    createdAt: branch.createdAt,
    updatedAt: branch.updatedAt,
  };
}

export function serializePermission(permission: Permission) {
  return { id: permission.id, code: permission.code, description: permission.description };
}

export function serializeRole(role: Role, permissionCodes: readonly string[]) {
  return {
    id: role.id,
    name: role.name,
    isSystem: role.isSystem,
    permissions: [...permissionCodes].sort(),
    version: role.version,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
  };
}

export function serializeSetting(
  row: OrganizationSetting | BranchSetting | null,
  key: string,
  value: unknown,
  scope: 'ORGANIZATION' | 'BRANCH',
  branchId?: string | null,
) {
  return {
    key,
    value,
    version: row?.version ?? 0,
    scope,
    ...(branchId !== undefined ? { branchId } : {}),
  };
}

export function serializeTaxRate(taxRate: TaxRate) {
  return {
    id: taxRate.id,
    name: taxRate.name,
    rateBp: taxRate.rateBp,
    isInclusive: taxRate.isInclusive,
    isActive: taxRate.isActive,
    version: taxRate.version,
    createdAt: taxRate.createdAt,
    updatedAt: taxRate.updatedAt,
  };
}

export function serializeUnit(unit: Unit) {
  return {
    id: unit.id,
    code: unit.code,
    nameEn: unit.nameEn,
    nameMy: unit.nameMy,
    allowsFraction: unit.allowsFraction,
    version: unit.version,
    createdAt: unit.createdAt,
    updatedAt: unit.updatedAt,
  };
}

export function serializeSyncState(state: DeviceSyncState | null) {
  if (!state) return null;
  return {
    lastDeviceSeq: Number(state.lastDeviceSeq),
    pulledSeq: Number(state.pulledSeq),
    lastPushAt: state.lastPushAt,
    lastPullAt: state.lastPullAt,
    storageUsageBytes: Number(state.storageUsageBytes),
    storageQuotaBytes: Number(state.storageQuotaBytes),
    pendingCount: state.pendingCount,
    rejectedCount: state.rejectedCount,
    clockOffsetMs: state.clockOffsetMs,
    payloadVersion: state.payloadVersion,
    bootstrapStatus: state.bootstrapStatus,
    updatedAt: state.updatedAt,
  };
}

export function serializeDevice(device: Device, syncState: DeviceSyncState | null = null) {
  return {
    id: device.id,
    branchId: device.branchId,
    installationId: device.installationId,
    deviceCode: device.deviceCode,
    name: device.name,
    publicKey: device.publicKey,
    platform: device.platform,
    appVersion: device.appVersion,
    status: device.status,
    accessMode: device.accessMode,
    revokedAt: device.revokedAt,
    replacedByDeviceId: device.replacedByDeviceId,
    lastSeenAt: device.lastSeenAt,
    registeredBy: device.registeredBy,
    createdAt: device.createdAt,
    syncState: serializeSyncState(syncState),
  };
}

export interface MemberRoleView {
  readonly roleId: string;
  readonly branchId: string | null;
}

export function serializeMember(
  member: OrganizationMember,
  user: Pick<User, 'id' | 'email' | 'phone' | 'name' | 'locale' | 'status'>,
  roles: readonly MemberRoleView[],
  permissionCodes: readonly string[],
) {
  return {
    id: member.id,
    userId: member.userId,
    displayName: member.displayName,
    status: member.status,
    permissionsVersion: member.permissionsVersion,
    version: member.version,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
    user: {
      id: user.id,
      email: user.email,
      phone: user.phone,
      name: user.name,
      locale: user.locale,
      status: user.status,
    },
    roles: roles.map((role) => ({ roleId: role.roleId, branchId: role.branchId })),
    permissions: [...new Set(permissionCodes)].sort(),
  };
}

export function serializeUserRole(role: UserRole): MemberRoleView {
  return { roleId: role.roleId, branchId: role.branchId };
}
