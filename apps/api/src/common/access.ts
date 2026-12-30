import type { AuthContext } from '../auth/auth.types.js';
import { forbidden } from './errors.js';

/** Branch-scoped roles may only act on their branches; null means all branches. */
export function assertBranchAllowed(auth: AuthContext, branchId: string): void {
  if (auth.allowedBranchIds !== null && !auth.allowedBranchIds.includes(branchId)) {
    throw forbidden('You do not have access to this branch');
  }
}

export function isBranchAllowed(auth: AuthContext, branchId: string): boolean {
  return auth.allowedBranchIds === null || auth.allowedBranchIds.includes(branchId);
}
