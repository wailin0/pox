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
import { z } from 'zod';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import {
  ClientIp,
  CurrentAuth,
  IdempotencyKey,
  RequirePermissions,
} from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { parseListQuery } from '../common/pagination.js';
import { optionalPhoneSchema } from '../common/request-schemas.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { PartiesService } from './parties.service.js';

const customerCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    phone: optionalPhoneSchema,
    note: z.string().max(2000).nullable().optional(),
    creditLimit: z.number().int().nonnegative().nullable().optional(),
    addresses: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            label: z.string().max(100).nullable().optional(),
            address: z.string().min(1).max(500),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

const customerPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: z.string().min(1).max(200).optional(),
    phone: optionalPhoneSchema,
    note: z.string().max(2000).nullable().optional(),
    creditLimit: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

const supplierCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    phone: optionalPhoneSchema,
    note: z.string().max(2000).nullable().optional(),
  })
  .strict();

const supplierPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: z.string().min(1).max(200).optional(),
    phone: optionalPhoneSchema,
    note: z.string().max(2000).nullable().optional(),
  })
  .strict();

const balanceAdjustmentSchema = z
  .object({
    type: z.enum(['OPENING', 'ADJUSTMENT']),
    amount: z
      .number()
      .int()
      .safe()
      .refine((v) => v !== 0, 'Amount must be non-zero'),
    reason: z.string().min(1).max(500),
    branchId: z.string().uuid().optional(),
  })
  .strict();

@Controller()
@UseGuards(UserAuthGuard, PermissionsGuard)
export class PartiesController {
  constructor(
    @Inject(PartiesService) private readonly parties: PartiesService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  @Get('customers')
  @RequirePermissions('customer.manage')
  async listCustomers(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const q = typeof query.q === 'string' ? query.q : undefined;
    return this.parties.listCustomers(auth, { ...parseListQuery(query), q });
  }

  @Get('customers/:id')
  @RequirePermissions('customer.manage')
  async getCustomer(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.parties.getCustomer(auth, parseUuid(rawId, 'id'));
  }

  @Post('customers')
  @RequirePermissions('customer.manage')
  async createCustomer(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.parties.createCustomer(auth, parseWith(customerCreateSchema, body), ip);
  }

  @Patch('customers/:id')
  @RequirePermissions('customer.manage')
  async updateCustomer(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.parties.updateCustomer(
      auth,
      parseUuid(rawId, 'id'),
      parseWith(customerPatchSchema, body),
      ip,
    );
  }

  @Delete('customers/:id')
  @HttpCode(204)
  @RequirePermissions('customer.manage')
  async deleteCustomer(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.parties.deleteCustomer(auth, parseUuid(rawId, 'id'), ip);
  }

  @Post('customers/:id/adjustments')
  @HttpCode(201)
  @RequirePermissions('ledger.adjust')
  async adjustCustomerBalance(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @IdempotencyKey() key: string | undefined,
    @ClientIp() ip: string,
  ) {
    const customerId = parseUuid(rawId, 'id');
    const input = parseWith(balanceAdjustmentSchema, body);
    const res = await this.idempotency.run(
      `customer.adjust:${auth.organizationId}:${customerId}`,
      key,
      input,
      async () => ({
        status: 201,
        body: await this.parties.adjustCustomerBalance(auth, customerId, input, ip),
      }),
    );
    return res.body;
  }

  @Get('customers/:id/transactions')
  @RequirePermissions('customer.manage')
  async listCustomerTransactions(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Query() query: unknown,
  ) {
    return this.parties.listCustomerTransactions(
      auth,
      parseUuid(rawId, 'id'),
      parseListQuery(query),
    );
  }

  @Get('suppliers')
  @RequirePermissions('supplier.manage')
  async listSuppliers(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const q = typeof query.q === 'string' ? query.q : undefined;
    return this.parties.listSuppliers(auth, { ...parseListQuery(query), q });
  }

  @Get('suppliers/:id')
  @RequirePermissions('supplier.manage')
  async getSupplier(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.parties.getSupplier(auth, parseUuid(rawId, 'id'));
  }

  @Post('suppliers')
  @RequirePermissions('supplier.manage')
  async createSupplier(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.parties.createSupplier(auth, parseWith(supplierCreateSchema, body), ip);
  }

  @Patch('suppliers/:id')
  @RequirePermissions('supplier.manage')
  async updateSupplier(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.parties.updateSupplier(
      auth,
      parseUuid(rawId, 'id'),
      parseWith(supplierPatchSchema, body),
      ip,
    );
  }

  @Delete('suppliers/:id')
  @HttpCode(204)
  @RequirePermissions('supplier.manage')
  async deleteSupplier(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.parties.deleteSupplier(auth, parseUuid(rawId, 'id'), ip);
  }

  @Post('suppliers/:id/adjustments')
  @HttpCode(201)
  @RequirePermissions('ledger.adjust')
  async adjustSupplierBalance(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @IdempotencyKey() key: string | undefined,
    @ClientIp() ip: string,
  ) {
    const supplierId = parseUuid(rawId, 'id');
    const input = parseWith(balanceAdjustmentSchema, body);
    const res = await this.idempotency.run(
      `supplier.adjust:${auth.organizationId}:${supplierId}`,
      key,
      input,
      async () => ({
        status: 201,
        body: await this.parties.adjustSupplierBalance(auth, supplierId, input, ip),
      }),
    );
    return res.body;
  }

  @Get('suppliers/:id/transactions')
  @RequirePermissions('supplier.manage')
  async listSupplierTransactions(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Query() query: unknown,
  ) {
    return this.parties.listSupplierTransactions(
      auth,
      parseUuid(rawId, 'id'),
      parseListQuery(query),
    );
  }
}
