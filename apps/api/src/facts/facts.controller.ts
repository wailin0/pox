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
import { z } from 'zod';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import { ClientIp, CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { parseListQuery } from '../common/pagination.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { FactsService, type FactFilter } from './facts.service.js';

const expenseCategoryCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    nameAlt: z.string().max(200).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const expenseCategoryPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: z.string().min(1).max(200).optional(),
    nameAlt: z.string().max(200).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

function parseFactFilter(query: Record<string, unknown>): FactFilter {
  const base = parseListQuery(query);
  const branchId =
    typeof query.branchId === 'string' && query.branchId
      ? parseUuid(query.branchId, 'branchId')
      : undefined;
  const from =
    typeof query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.from)
      ? query.from
      : undefined;
  const to =
    typeof query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : undefined;
  return { ...base, branchId, from, to };
}

@Controller()
@UseGuards(UserAuthGuard, PermissionsGuard)
export class FactsController {
  constructor(@Inject(FactsService) private readonly facts: FactsService) {}

  @Get('sales')
  @RequirePermissions('report.view')
  async listSales(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.facts.listSales(auth, parseFactFilter(query));
  }

  @Get('sales/:id')
  @RequirePermissions('report.view')
  async getSale(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.facts.getSale(auth, parseUuid(rawId, 'id'));
  }

  @Get('returns')
  @RequirePermissions('report.view')
  async listReturns(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.facts.listReturns(auth, parseFactFilter(query));
  }

  @Get('returns/:id')
  @RequirePermissions('report.view')
  async getReturn(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.facts.getReturn(auth, parseUuid(rawId, 'id'));
  }

  @Get('refunds')
  @RequirePermissions('report.view')
  async listRefunds(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.facts.listRefunds(auth, parseFactFilter(query));
  }

  @Get('inventory')
  @RequirePermissions('report.view')
  async listInventory(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const lowStock = query.lowStock === 'true';
    return this.facts.listInventory(auth, { ...parseFactFilter(query), lowStock });
  }

  @Get('inventory/movements')
  @RequirePermissions('report.view')
  async listInventoryMovements(
    @CurrentAuth() auth: AuthContext,
    @Query() query: Record<string, unknown>,
  ) {
    const variantId =
      typeof query.variantId === 'string' && query.variantId
        ? parseUuid(query.variantId, 'variantId')
        : undefined;
    return this.facts.listInventoryMovements(auth, { ...parseFactFilter(query), variantId });
  }

  @Get('stock-transfers')
  @RequirePermissions('inventory.transfer')
  async listStockTransfers(
    @CurrentAuth() auth: AuthContext,
    @Query() query: Record<string, unknown>,
  ) {
    return this.facts.listStockTransfers(auth, parseFactFilter(query));
  }

  @Get('purchases')
  @RequirePermissions('purchase.manage')
  async listPurchases(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.facts.listPurchases(auth, parseFactFilter(query));
  }

  @Get('purchases/:id')
  @RequirePermissions('purchase.manage')
  async getPurchase(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.facts.getPurchase(auth, parseUuid(rawId, 'id'));
  }

  @Get('expenses')
  @RequirePermissions('report.view')
  async listExpenses(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.facts.listExpenses(auth, parseFactFilter(query));
  }

  @Get('expense-categories')
  @RequirePermissions('expense.manage')
  async listExpenseCategories(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.facts.listExpenseCategories(auth, parseListQuery(query));
  }

  @Post('expense-categories')
  @RequirePermissions('expense.manage')
  async createExpenseCategory(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.facts.createExpenseCategory(auth, parseWith(expenseCategoryCreateSchema, body), ip);
  }

  @Patch('expense-categories/:id')
  @RequirePermissions('expense.manage')
  async updateExpenseCategory(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.facts.updateExpenseCategory(
      auth,
      parseUuid(rawId, 'id'),
      parseWith(expenseCategoryPatchSchema, body),
      ip,
    );
  }

  @Get('cash-sessions')
  @RequirePermissions('report.view')
  async listCashSessions(
    @CurrentAuth() auth: AuthContext,
    @Query() query: Record<string, unknown>,
  ) {
    return this.facts.listCashSessions(auth, parseFactFilter(query));
  }

  @Get('cash-sessions/:id')
  @RequirePermissions('report.view')
  async getCashSession(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.facts.getCashSession(auth, parseUuid(rawId, 'id'));
  }
}
