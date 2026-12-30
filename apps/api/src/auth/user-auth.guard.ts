import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service.js';
import { forbidden, unauthenticated } from '../common/errors.js';
import { PERMISSIONS_KEY } from './auth.decorators.js';
import { TokenService } from './token.service.js';
import type { AuthContext, AuthenticatedRequest } from './auth.types.js';

function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

@Injectable()
export class UserAuthGuard implements CanActivate {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = bearerToken(request.headers.authorization);
    if (!token) throw unauthenticated();
    let claims;
    try {
      claims = await this.tokens.verifyUserToken(token);
    } catch {
      throw unauthenticated('Invalid or expired access token');
    }
    const auth = await this.prisma.tenant(claims.organizationId, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: claims.userId } });
      if (!user || user.status !== 'ACTIVE') return null;
      const member = await tx.organizationMember.findFirst({
        where: {
          id: claims.memberId,
          organizationId: claims.organizationId,
          userId: claims.userId,
          status: 'ACTIVE',
          deletedAt: null,
        },
      });
      if (!member) return null;
      const assignments = await tx.userRole.findMany({
        where: { organizationId: claims.organizationId, memberId: member.id },
        include: {
          role: {
            include: {
              rolePermissions: { include: { permission: true } },
            },
          },
        },
      });
      const activeAssignments = assignments.filter((a) => a.role.deletedAt === null);
      const permissions = new Set<string>();
      for (const assignment of activeAssignments) {
        for (const rp of assignment.role.rolePermissions) {
          permissions.add(rp.permission.code);
        }
      }
      const allBranches = activeAssignments.some((a) => a.branchId === null);
      const allowedBranchIds = allBranches
        ? null
        : [
            ...new Set(
              activeAssignments.map((a) => a.branchId).filter((id): id is string => id !== null),
            ),
          ];
      const result: AuthContext = {
        userId: user.id,
        organizationId: claims.organizationId,
        memberId: member.id,
        permissions,
        roleIds: [...new Set(activeAssignments.map((a) => a.roleId))],
        allowedBranchIds,
      };
      return result;
    });
    if (!auth) throw unauthenticated('Session is no longer valid');
    request.auth = auth;
    return true;
  }
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required =
      this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (required.length === 0) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    if (!auth) throw unauthenticated();
    for (const code of required) {
      if (!auth.permissions.has(code)) {
        throw forbidden(`Missing permission: ${code}`);
      }
    }
    return true;
  }
}
