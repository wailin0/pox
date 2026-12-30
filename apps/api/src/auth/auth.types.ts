import type { PermissionCode } from '@pos/domain';

export interface AuthContext {
  readonly userId: string;
  readonly organizationId: string;
  readonly memberId: string;
  readonly permissions: ReadonlySet<string>;
  readonly roleIds: readonly string[];
  /** null means all branches (a role assignment with branch_id NULL). */
  readonly allowedBranchIds: readonly string[] | null;
}

export interface DeviceAuthContext {
  readonly organizationId: string;
  readonly branchId: string;
  readonly deviceId: string;
  readonly deviceCode: string;
}

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  auth?: AuthContext;
  deviceAuth?: DeviceAuthContext;
  requestId?: string;
}

export type { PermissionCode };
