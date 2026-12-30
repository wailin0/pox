import {
  Body,
  Controller,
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
import { DeviceAuthGuard } from '../auth/device-auth.guard.js';
import {
  ClientIp,
  CurrentAuth,
  CurrentDevice,
  RequirePermissions,
} from '../auth/auth.decorators.js';
import type { AuthContext, DeviceAuthContext } from '../auth/auth.types.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { parseListQuery } from '../common/pagination.js';
import {
  deviceCreateSchema,
  devicePatchSchema,
  deviceReasonSchema,
  deviceReplaceSchema,
  heartbeatSchema,
} from '../common/request-schemas.js';
import { DevicesService } from './devices.service.js';

@Controller('devices')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly devices: DevicesService) {}

  @Post()
  @RequirePermissions('device.manage')
  @HttpCode(201)
  async register(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(deviceCreateSchema, body);
    return this.devices.register(auth, input, ip);
  }

  @Get()
  @RequirePermissions('device.manage')
  async list(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.devices.list(auth, parseListQuery(query));
  }

  @Patch(':id')
  @RequirePermissions('device.manage')
  async rename(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(devicePatchSchema, body);
    return this.devices.rename(auth, parseUuid(rawId, 'id'), input.name, ip);
  }

  @Post(':id/revoke')
  @HttpCode(204)
  @RequirePermissions('device.manage')
  async revoke(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ): Promise<void> {
    const input = parseWith(deviceReasonSchema, body);
    await this.devices.revoke(auth, parseUuid(rawId, 'id'), input.reason, ip);
  }

  @Post(':id/restore')
  @HttpCode(204)
  @RequirePermissions('device.manage')
  async restore(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ): Promise<void> {
    const input = parseWith(deviceReasonSchema, body);
    await this.devices.restore(auth, parseUuid(rawId, 'id'), input.reason, ip);
  }

  @Post(':id/replace')
  @HttpCode(204)
  @RequirePermissions('device.manage')
  async replace(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ): Promise<void> {
    const input = parseWith(deviceReplaceSchema, body);
    await this.devices.replace(auth, parseUuid(rawId, 'id'), input.newDeviceId, ip);
  }
}

@Controller('devices/me')
export class DeviceHeartbeatController {
  constructor(@Inject(DevicesService) private readonly devices: DevicesService) {}

  @Post('heartbeat')
  @HttpCode(200)
  @UseGuards(DeviceAuthGuard)
  async heartbeat(@CurrentDevice() device: DeviceAuthContext, @Body() body: unknown) {
    const input = parseWith(heartbeatSchema, body);
    return this.devices.heartbeat(device, input);
  }
}
