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
import { taxRateCreateSchema, taxRatePatchSchema } from '../common/request-schemas.js';
import { TaxRatesService } from './tax-rates.service.js';

@Controller('tax-rates')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class TaxRatesController {
  constructor(@Inject(TaxRatesService) private readonly taxRates: TaxRatesService) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.taxRates.list(auth, parseListQuery(query));
  }

  @Post()
  @RequirePermissions('settings.manage')
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown, @ClientIp() ip: string) {
    const input = parseWith(taxRateCreateSchema, body);
    return this.taxRates.create(auth, input, ip);
  }

  @Patch(':id')
  @RequirePermissions('settings.manage')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(taxRatePatchSchema, body);
    return this.taxRates.update(auth, parseUuid(rawId, 'id'), input, ip);
  }
}
