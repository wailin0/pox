import { Body, Controller, Get, HttpCode, Inject, Param, Put, UseGuards } from '@nestjs/common';
import { UserAuthGuard, PermissionsGuard } from '../auth/user-auth.guard.js';
import { ClientIp, CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { settingPutSchema } from '../common/request-schemas.js';
import { SettingsService } from './settings.service.js';

@Controller()
@UseGuards(UserAuthGuard, PermissionsGuard)
export class SettingsController {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  @Get('settings')
  async listOrganization(@CurrentAuth() auth: AuthContext) {
    return this.settings.listOrganization(auth);
  }

  @Put('settings/:key')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  async putOrganization(
    @CurrentAuth() auth: AuthContext,
    @Param('key') key: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(settingPutSchema, body);
    return this.settings.putOrganization(auth, decodeURIComponent(key), input, ip);
  }

  @Get('branches/:id/settings')
  async listBranch(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.settings.listBranch(auth, parseUuid(rawId, 'id'));
  }

  @Put('branches/:id/settings/:key')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  async putBranch(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Param('key') key: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const branchId = parseUuid(rawId, 'id');
    const input = parseWith(settingPutSchema, body);
    return this.settings.putBranch(auth, branchId, decodeURIComponent(key), input, ip);
  }
}
