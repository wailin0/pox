import {
  Body,
  Controller,
  Get,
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
import { parseUuid, parseWith } from '../common/zod.js';
import { parseListQuery } from '../common/pagination.js';
import { unitCreateSchema, unitPatchSchema } from '../common/request-schemas.js';
import { UnitsService } from './units.service.js';

@Controller('units')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class UnitsController {
  constructor(@Inject(UnitsService) private readonly units: UnitsService) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.units.list(auth, parseListQuery(query));
  }

  @Post()
  @RequirePermissions('product.manage')
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(unitCreateSchema, body);
    return this.units.create(auth, input, ip);
  }

  @Patch(':id')
  @RequirePermissions('product.manage')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(unitPatchSchema, body);
    return this.units.update(auth, parseUuid(rawId, 'id'), input, ip);
  }
}
