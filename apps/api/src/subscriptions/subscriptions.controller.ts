import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import { CurrentPlatform, PlatformAuthGuard } from '../auth/platform-auth.guard.js';
import {
  ClientIp,
  CurrentAuth,
  IdempotencyKey,
  RequirePermissions,
} from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import type { PlatformTokenClaims } from '../auth/token.service.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { parseListQuery } from '../common/pagination.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { SubscriptionsService } from './subscriptions.service.js';

const planChangeSchema = z.object({ planCode: z.string().min(1).max(40) }).strict();

const retainedSchema = z
  .object({
    deviceIds: z.array(z.string().uuid()),
    memberIds: z.array(z.string().uuid()),
  })
  .strict();

const proofUrlSchema = z
  .object({
    contentType: z.string().min(1).max(100),
    size: z.number().int().positive(),
  })
  .strict();

const submitPaymentSchema = z
  .object({
    planCode: z.string().min(1).max(40),
    months: z.number().int().min(1).max(24),
    method: z.enum(['KBZPAY', 'WAVEPAY', 'BANK_TRANSFER']),
    amount: z.number().int().positive(),
    transactionRef: z.string().min(3).max(120),
    proofObjectKey: z.string().min(1).max(500),
  })
  .strict();

const rejectPaymentSchema = z
  .object({
    reason: z.string().min(1).max(500),
  })
  .strict();

@Controller('subscription')
export class SubscriptionsController {
  constructor(
    @Inject(SubscriptionsService) private readonly subscriptions: SubscriptionsService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  @Get('plans')
  async listPlans() {
    return this.subscriptions.listPlans();
  }

  @Get()
  @UseGuards(UserAuthGuard)
  async getCurrent(@CurrentAuth() auth: AuthContext) {
    return this.subscriptions.getCurrent(auth);
  }

  @Post('change')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  async changePlan(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(planChangeSchema, body);
    return this.subscriptions.changePlan(auth, input.planCode, ip);
  }

  @Put('retained')
  @HttpCode(204)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  async setRetained(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.subscriptions.setRetained(auth, parseWith(retainedSchema, body), ip);
  }

  @Get('payment-instructions')
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  getPaymentInstructions() {
    return this.subscriptions.getPaymentInstructions();
  }

  @Post('cancel')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  async cancel(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string) {
    return this.subscriptions.cancel(auth, ip);
  }

  @Post('payments/proof-url')
  @HttpCode(200)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  async proofUrl(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    return this.subscriptions.requestPaymentProofUrl(auth, parseWith(proofUrlSchema, body));
  }

  @Post('payments')
  @HttpCode(201)
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  async submitPayment(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @IdempotencyKey() key: string | undefined,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(submitPaymentSchema, body);
    const res = await this.idempotency.run(
      `subscription.payment:${auth.organizationId}`,
      key,
      input,
      async () => ({
        status: 201,
        body: await this.subscriptions.submitPayment(auth, input, ip),
      }),
    );
    return res.body;
  }

  @Get('payments')
  @UseGuards(UserAuthGuard, PermissionsGuard)
  @RequirePermissions('subscription.manage')
  async listPayments(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.subscriptions.listTenantPayments(auth, parseListQuery(query));
  }
}

@Controller('platform')
@UseGuards(PlatformAuthGuard)
export class PlatformController {
  constructor(@Inject(SubscriptionsService) private readonly subscriptions: SubscriptionsService) {}

  @Get('payments')
  async listPayments(@Query() query: Record<string, unknown>) {
    const status = typeof query.status === 'string' && query.status ? query.status : undefined;
    return this.subscriptions.listPlatformPayments({ ...parseListQuery(query), status });
  }

  @Post('payments/:id/approve')
  @HttpCode(200)
  async approvePayment(
    @CurrentPlatform() operator: PlatformTokenClaims,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ) {
    return this.subscriptions.approvePayment(operator, parseUuid(rawId, 'id'), ip);
  }

  @Post('payments/:id/reject')
  @HttpCode(200)
  async rejectPayment(
    @CurrentPlatform() operator: PlatformTokenClaims,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(rejectPaymentSchema, body);
    return this.subscriptions.rejectPayment(operator, parseUuid(rawId, 'id'), input.reason, ip);
  }

  @Get('organizations')
  async listOrganizations(@Query() query: unknown) {
    return this.subscriptions.listPlatformOrganizations(parseListQuery(query));
  }
}
