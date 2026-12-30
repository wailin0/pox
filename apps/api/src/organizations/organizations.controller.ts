import { Body, Controller, Get, Inject, Patch, UseGuards } from '@nestjs/common';
import { UserAuthGuard, PermissionsGuard } from '../auth/user-auth.guard.js';
import { ClientIp, CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { parseWith } from '../common/zod.js';
import { organizationPatchSchema } from '../common/request-schemas.js';
import { OrganizationsService } from './organizations.service.js';

@Controller('organizations')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class OrganizationsController {
  constructor(@Inject(OrganizationsService) private readonly organizations: OrganizationsService) {}

  @Get('current')
  async getCurrent(@CurrentAuth() auth: AuthContext) {
    return this.organizations.getCurrent(auth);
  }

  @Patch('current')
  @RequirePermissions('settings.manage')
  async update(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(organizationPatchSchema, body);
    return this.organizations.update(auth, input, ip);
  }
}
