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
import { branchCreateSchema, branchPatchSchema } from '../common/request-schemas.js';
import { BranchesService } from './branches.service.js';

@Controller('branches')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class BranchesController {
  constructor(@Inject(BranchesService) private readonly branches: BranchesService) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.branches.list(auth, parseListQuery(query));
  }

  @Post()
  @RequirePermissions('settings.manage')
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(branchCreateSchema, body);
    return this.branches.create(auth, input, ip);
  }

  @Patch(':id')
  @RequirePermissions('settings.manage')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const id = parseUuid(rawId, 'id');
    const input = parseWith(branchPatchSchema, body);
    return this.branches.update(auth, id, input, ip);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('settings.manage')
  async deactivate(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    const id = parseUuid(rawId, 'id');
    await this.branches.deactivate(auth, id, ip);
  }
}
