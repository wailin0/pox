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
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UserAuthGuard, PermissionsGuard } from '../auth/user-auth.guard.js';
import { ClientIp, CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { parseListQuery } from '../common/pagination.js';
import {
  invitationCreateSchema,
  staffCreateSchema,
  staffPatchSchema,
  staffPinSchema,
} from '../common/request-schemas.js';
import { StaffService } from './staff.service.js';

@Controller('staff')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class StaffController {
  constructor(@Inject(StaffService) private readonly staff: StaffService) {}

  @Get()
  @RequirePermissions('staff.manage')
  async list(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.staff.list(auth, parseListQuery(query));
  }

  @Post()
  @RequirePermissions('staff.manage')
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(staffCreateSchema, body);
    return this.staff.create(auth, input, ip);
  }

  @Post('invitations')
  @RequirePermissions('staff.manage')
  async invite(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(invitationCreateSchema, body);
    return this.staff.invite(auth, input, ip);
  }

  @Patch(':id')
  @RequirePermissions('staff.manage')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(staffPatchSchema, body);
    return this.staff.update(auth, parseUuid(rawId, 'id'), input, ip);
  }

  @Put(':id/pin')
  @HttpCode(204)
  async setPin(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ): Promise<void> {
    const input = parseWith(staffPinSchema, body);
    await this.staff.setPin(auth, parseUuid(rawId, 'id'), input.pin, ip);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('staff.manage')
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.staff.remove(auth, parseUuid(rawId, 'id'), ip);
  }
}
