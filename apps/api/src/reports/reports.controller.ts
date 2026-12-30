import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import { CurrentAuth, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { parseUuid } from '../common/zod.js';
import { ReportsService, type ReportRange } from './reports.service.js';

function defaultRange(query: Record<string, unknown>): ReportRange {
  const today = new Date().toISOString().slice(0, 10);
  const from =
    typeof query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : today;
  const to =
    typeof query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : today;
  const branchId =
    typeof query.branchId === 'string' && query.branchId
      ? parseUuid(query.branchId, 'branchId')
      : undefined;
  return { from, to, branchId };
}

@Controller('reports')
@UseGuards(UserAuthGuard, PermissionsGuard)
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly reports: ReportsService) {}

  @Get('sales-summary')
  @RequirePermissions('report.view')
  async salesSummary(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const groupBy = query.groupBy === 'month' ? 'month' : 'day';
    return this.reports.salesSummary(auth, { ...defaultRange(query), groupBy });
  }

  @Get('sales-by')
  @RequirePermissions('report.view')
  async salesBy(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const dim = query.dimension;
    const dimension =
      dim === 'category' || dim === 'paymentMethod' || dim === 'member' ? dim : 'product';
    return this.reports.salesBy(auth, { ...defaultRange(query), dimension });
  }

  @Get('inventory')
  @RequirePermissions('report.view')
  async inventory(@CurrentAuth() auth: AuthContext, @Query('branchId') rawBranchId?: string) {
    const branchId = rawBranchId ? parseUuid(rawBranchId, 'branchId') : undefined;
    return this.reports.inventoryReport(auth, branchId, false);
  }

  @Get('low-stock')
  @RequirePermissions('report.view')
  async lowStock(@CurrentAuth() auth: AuthContext, @Query('branchId') rawBranchId?: string) {
    const branchId = rawBranchId ? parseUuid(rawBranchId, 'branchId') : undefined;
    return this.reports.inventoryReport(auth, branchId, true);
  }

  @Get('profit')
  @RequirePermissions('report.view', 'report.profit')
  async profit(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.reports.profitReport(auth, defaultRange(query));
  }

  @Get('dashboard')
  @RequirePermissions('report.view')
  async dashboard(@CurrentAuth() auth: AuthContext, @Query('branchId') rawBranchId?: string) {
    const branchId = rawBranchId ? parseUuid(rawBranchId, 'branchId') : undefined;
    return this.reports.dashboard(auth, branchId);
  }

  @Get('expenses')
  @RequirePermissions('report.view')
  async expenses(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.reports.expensesReport(auth, defaultRange(query));
  }

  @Get('customer-balances')
  @RequirePermissions('report.view')
  async customerBalances(@CurrentAuth() auth: AuthContext) {
    return this.reports.customerBalances(auth);
  }

  @Get('supplier-balances')
  @RequirePermissions('report.view')
  async supplierBalances(@CurrentAuth() auth: AuthContext) {
    return this.reports.supplierBalances(auth);
  }

  @Get('cash-sessions')
  @RequirePermissions('report.view')
  async cashSessions(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.reports.cashSessionsReport(auth, defaultRange(query));
  }
}
