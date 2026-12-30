import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UserAuthGuard, PermissionsGuard } from '../auth/user-auth.guard.js';
import { ClientIp, CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { parseWith, parseUuid } from '../common/zod.js';
import { parseListQuery } from '../common/pagination.js';
import { roleCreateSchema, rolePatchSchema } from '../common/request-schemas.js';
import { RolesService } from './roles.service.js';

@Controller()
@UseGuards(UserAuthGuard, PermissionsGuard)
export class RolesController {
  constructor(@Inject(RolesService) private readonly roles: RolesService) {}

  @Get('roles')
  @RequirePermissions('staff.manage')
  async listRoles(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.roles.listRoles(auth, parseListQuery(query));
  }

  @Get('permissions')
  @RequirePermissions('staff.manage')
  async listPermissions(@Query() query: unknown) {
    return this.roles.listPermissions(parseListQuery(query));
  }

  @Post('roles')
  @RequirePermissions('role.manage')
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(roleCreateSchema, body);
    return this.roles.create(auth, input, ip);
  }

  @Patch('roles/:id')
  @RequirePermissions('role.manage')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const id = parseUuid(rawId, 'id');
    const input = parseWith(rolePatchSchema, body);
    return this.roles.update(auth, id, input, ip);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermissions('role.manage')
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.roles.remove(auth, parseUuid(rawId, 'id'), ip);
  }
}
