import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { isBranchAllowed } from '../common/access.js';
import { validationFailed } from '../common/errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  bigIntToNullableNumber,
  bigIntToNumber,
  decimalToE4,
  decimalToMilli,
  formatBusinessDate,
  isoDateOnly,
  parseBusinessDate,
} from '../sync/sync.types.js';

export interface ReportRange {
  readonly from: string;
  readonly to: string;
  readonly branchId?: string | undefined;
}

@Injectable()
export class ReportsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private assertValidRange(from: string, to: string): { fromDate: Date; toDate: Date } {
    const fromDate = parseBusinessDate(from);
    const toDate = parseBusinessDate(to);
    const diffDays = (toDate.getTime() - fromDate.getTime()) / (24 * 60 * 60 * 1000);
    if (diffDays < 0 || diffDays > 366) {
      throw validationFailed([
        { path: 'from', code: 'invalid_range', message: 'Report range must be 0..366 days' },
      ]);
    }
    return { fromDate, toDate };
  }

  private branchFilter(auth: AuthContext, branchId?: string) {
    if (branchId) {
      return isBranchAllowed(auth, branchId) ? { equals: branchId } : { in: [] as string[] };
    }
    return auth.allowedBranchIds ? { in: [...auth.allowedBranchIds] } : undefined;
  }

  private async devicesPendingCount(
    tx: Parameters<Parameters<PrismaService['tenant']>[1]>[0],
    organizationId: string,
    branchId?: string,
  ): Promise<number> {
    return tx.deviceSyncState.count({
      where: {
        organizationId,
        pendingCount: { gt: 0 },
        device: {
          status: 'ACTIVE',
          ...(branchId ? { branchId } : {}),
        },
      },
    });
  }

  async salesSummary(auth: AuthContext, range: ReportRange & { groupBy: 'day' | 'month' }) {
    const { fromDate, toDate } = this.assertValidRange(range.from, range.to);
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, range.branchId);
      const [sales, returns, devicesPending] = await Promise.all([
        tx.sale.findMany({
          where: {
            organizationId: auth.organizationId,
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
        }),
        tx.saleReturn.findMany({
          where: {
            organizationId: auth.organizationId,
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
        }),
        this.devicesPendingCount(tx, auth.organizationId, range.branchId),
      ]);

      const buckets = new Map<
        string,
        {
          date: string;
          sales: number;
          gross: number;
          discounts: number;
          tax: number;
          returns: number;
          net: number;
        }
      >();
      const keyOf = (d: Date) => {
        const iso = isoDateOnly(d);
        return range.groupBy === 'month' ? iso.slice(0, 7) : iso;
      };
      const getBucket = (k: string) => {
        let b = buckets.get(k);
        if (!b) {
          b = { date: k, sales: 0, gross: 0, discounts: 0, tax: 0, returns: 0, net: 0 };
          buckets.set(k, b);
        }
        return b;
      };

      for (const s of sales) {
        const b = getBucket(keyOf(s.businessDate));
        b.sales += 1;
        b.gross += bigIntToNumber(s.subtotal);
        b.discounts += bigIntToNumber(s.lineDiscountTotal) + bigIntToNumber(s.orderDiscountTotal);
        b.tax += bigIntToNumber(s.taxTotal);
        b.net += bigIntToNumber(s.total);
      }
      for (const r of returns) {
        const b = getBucket(keyOf(r.businessDate));
        const retAmt = bigIntToNumber(r.total);
        b.returns += retAmt;
        b.net -= retAmt;
      }

      const rows = [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date));
      return { generatedAt: new Date().toISOString(), devicesPending, rows };
    });
  }

  async salesBy(
    auth: AuthContext,
    range: ReportRange & { dimension: 'product' | 'category' | 'paymentMethod' | 'member' },
  ) {
    const { fromDate, toDate } = this.assertValidRange(range.from, range.to);
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, range.branchId);
      const devicesPending = await this.devicesPendingCount(
        tx,
        auth.organizationId,
        range.branchId,
      );

      if (range.dimension === 'paymentMethod') {
        const payments = await tx.salePayment.findMany({
          where: {
            organizationId: auth.organizationId,
            sale: {
              businessDate: { gte: fromDate, lte: toDate },
              ...(bf ? { branchId: bf } : {}),
            },
          },
        });
        const map = new Map<string, { key: string; count: number; total: number }>();
        for (const p of payments) {
          const cur = map.get(p.method) ?? { key: p.method, count: 0, total: 0 };
          cur.count += 1;
          cur.total += bigIntToNumber(p.amount);
          map.set(p.method, cur);
        }
        return { generatedAt: new Date().toISOString(), devicesPending, rows: [...map.values()] };
      }

      if (range.dimension === 'member') {
        const sales = await tx.sale.findMany({
          where: {
            organizationId: auth.organizationId,
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
        });
        const members = await tx.organizationMember.findMany({
          where: { organizationId: auth.organizationId },
          select: { id: true, displayName: true },
        });
        const nameById = new Map(members.map((m) => [m.id, m.displayName]));
        const map = new Map<string, { key: string; label: string; count: number; total: number }>();
        for (const s of sales) {
          const cur = map.get(s.createdBy) ?? {
            key: s.createdBy,
            label: nameById.get(s.createdBy) ?? s.createdBy,
            count: 0,
            total: 0,
          };
          cur.count += 1;
          cur.total += bigIntToNumber(s.total);
          map.set(s.createdBy, cur);
        }
        return { generatedAt: new Date().toISOString(), devicesPending, rows: [...map.values()] };
      }

      const items = await tx.saleItem.findMany({
        where: {
          organizationId: auth.organizationId,
          sale: {
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
        },
        include: {
          variant: {
            include: {
              product: { include: { category: { select: { id: true, name: true } } } },
            },
          },
        },
      });
      const map = new Map<
        string,
        { key: string; label: string; qtyMilli: number; total: number }
      >();
      for (const item of items) {
        const key =
          range.dimension === 'product'
            ? item.variant.productId
            : (item.variant.product.categoryId ?? 'uncategorized');
        const label =
          range.dimension === 'product'
            ? item.productName
            : (item.variant.product.category?.name ?? 'Uncategorized');
        const cur = map.get(key) ?? { key, label, qtyMilli: 0, total: 0 };
        cur.qtyMilli += decimalToMilli(item.quantity);
        cur.total += bigIntToNumber(item.netTotal);
        map.set(key, cur);
      }
      const rows = [...map.values()].sort((a, b) => b.total - a.total);
      return { generatedAt: new Date().toISOString(), devicesPending, rows };
    });
  }

  async inventoryReport(auth: AuthContext, branchId?: string, lowStockOnly = false) {
    const canSeeCost = auth.permissions.has('report.profit');
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, branchId);
      const [rows, devicesPending] = await Promise.all([
        tx.inventory.findMany({
          where: { organizationId: auth.organizationId, ...(bf ? { branchId: bf } : {}) },
          include: {
            variant: { include: { product: { select: { name: true, nameAlt: true } } } },
          },
        }),
        this.devicesPendingCount(tx, auth.organizationId, branchId),
      ]);
      const mapped = rows
        .filter((r) => {
          if (!lowStockOnly) return true;
          if (r.variant.lowStockThreshold === null) return false;
          return decimalToMilli(r.quantity) <= decimalToMilli(r.variant.lowStockThreshold);
        })
        .map((r) => {
          const qtyMilli = decimalToMilli(r.quantity);
          const avgCostE4 = decimalToE4(r.averageCost) ?? 0;
          const stockValue = Math.round((qtyMilli / 1000) * (avgCostE4 / 10_000));
          return {
            branchId: r.branchId,
            variantId: r.variantId,
            productName: r.variant.product.name,
            variantName: r.variant.name,
            sku: r.variant.sku,
            qtyMilli,
            lowStockThresholdMilli:
              r.variant.lowStockThreshold !== null
                ? decimalToMilli(r.variant.lowStockThreshold)
                : null,
            ...(canSeeCost ? { averageCostE4: avgCostE4, stockValue } : {}),
          };
        });
      return { generatedAt: new Date().toISOString(), devicesPending, rows: mapped };
    });
  }

  async profitReport(auth: AuthContext, range: ReportRange) {
    const { fromDate, toDate } = this.assertValidRange(range.from, range.to);
    return this.prisma.tenant(auth.organizationId, async (tx) =>
      this.profitReportInTx(tx, auth, fromDate, toDate, range.branchId),
    );
  }

  private async profitReportInTx(
    tx: Parameters<Parameters<PrismaService['tenant']>[1]>[0],
    auth: AuthContext,
    fromDate: Date,
    toDate: Date,
    branchId?: string,
  ) {
    const bf = this.branchFilter(auth, branchId);
    const [sales, saleItems, returns, returnItems, expenses, devicesPending] = await Promise.all([
      tx.sale.findMany({
        where: {
          organizationId: auth.organizationId,
          businessDate: { gte: fromDate, lte: toDate },
          ...(bf ? { branchId: bf } : {}),
        },
      }),
      tx.saleItem.findMany({
        where: {
          organizationId: auth.organizationId,
          sale: {
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
        },
      }),
      tx.saleReturn.findMany({
        where: {
          organizationId: auth.organizationId,
          businessDate: { gte: fromDate, lte: toDate },
          ...(bf ? { branchId: bf } : {}),
        },
      }),
      tx.saleReturnItem.findMany({
        where: {
          organizationId: auth.organizationId,
          restock: true,
          saleReturn: {
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
        },
        include: { saleItem: { select: { unitFactor: true, unitCost: true } } },
      }),
      tx.expense.findMany({
        where: {
          organizationId: auth.organizationId,
          voidedAt: null,
          businessDate: { gte: fromDate, lte: toDate },
          ...(bf ? { branchId: bf } : {}),
        },
      }),
      this.devicesPendingCount(tx, auth.organizationId, branchId),
    ]);

    // API_SPECIFICATION §8: revenue = net sales - returns, excluding tax.
    const salesExTax = sales.reduce(
      (sum, s) => sum + (bigIntToNumber(s.total) - bigIntToNumber(s.taxTotal)),
      0,
    );
    const returnsExTax = returns.reduce((sum, r) => sum + bigIntToNumber(r.total), 0);
    const revenue = salesExTax - returnsExTax;

    // COGS = sum(base qty * unit_cost snapshot) less restocked returns.
    let cogs = 0;
    for (const item of saleItems) {
      const costE4 = decimalToE4(item.unitCost);
      if (costE4 === null) continue;
      const baseQtyMilli = (decimalToMilli(item.quantity) * decimalToMilli(item.unitFactor)) / 1000;
      cogs += Math.round((baseQtyMilli / 1000) * (costE4 / 10_000));
    }
    for (const ri of returnItems) {
      const costE4 = decimalToE4(ri.saleItem.unitCost);
      if (costE4 === null) continue;
      const baseQtyMilli =
        (decimalToMilli(ri.quantity) * decimalToMilli(ri.saleItem.unitFactor)) / 1000;
      cogs -= Math.round((baseQtyMilli / 1000) * (costE4 / 10_000));
    }

    const expensesTotal = expenses.reduce((sum, e) => sum + bigIntToNumber(e.amount), 0);
    const estimatedProfit = revenue - cogs - expensesTotal;

    return {
      generatedAt: new Date().toISOString(),
      devicesPending,
      revenue,
      costOfGoods: cogs,
      expenses: expensesTotal,
      estimatedProfit,
    };
  }

  async dashboard(auth: AuthContext, branchId?: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, branchId);
      const branch = branchId
        ? await tx.branch.findFirst({
            where: { id: branchId, organizationId: auth.organizationId },
          })
        : await tx.branch.findFirst({
            where: { organizationId: auth.organizationId, deletedAt: null },
          });
      const businessDateStr = formatBusinessDate(new Date(), branch?.timeZone ?? 'Asia/Yangon');
      const todayDate = parseBusinessDate(businessDateStr);

      const [
        todaySales,
        todayPayments,
        unverifiedPayments,
        openCashSessions,
        devicesPending,
        openConflicts,
        pendingQuarantine,
        customers,
        invRows,
      ] = await Promise.all([
        tx.sale.findMany({
          where: {
            organizationId: auth.organizationId,
            businessDate: todayDate,
            ...(bf ? { branchId: bf } : {}),
          },
        }),
        tx.salePayment.findMany({
          where: {
            organizationId: auth.organizationId,
            sale: { businessDate: todayDate, ...(bf ? { branchId: bf } : {}) },
          },
        }),
        tx.salePayment.count({
          where: {
            organizationId: auth.organizationId,
            verificationStatus: 'UNVERIFIED',
            sale: { ...(bf ? { branchId: bf } : {}) },
          },
        }),
        tx.cashSession.count({
          where: {
            organizationId: auth.organizationId,
            status: 'OPEN',
            ...(bf ? { branchId: bf } : {}),
          },
        }),
        this.devicesPendingCount(tx, auth.organizationId, branchId),
        tx.syncConflict.count({
          where: {
            organizationId: auth.organizationId,
            status: 'OPEN',
            ...(branchId ? { OR: [{ branchId: null }, { branchId }] } : {}),
          },
        }),
        tx.quarantinedOperation.count({
          where: {
            organizationId: auth.organizationId,
            decision: 'PENDING',
            ...(branchId ? { branchId } : {}),
          },
        }),
        tx.customer.findMany({
          where: { organizationId: auth.organizationId, deletedAt: null, balance: { gt: 0n } },
          select: { balance: true },
        }),
        tx.inventory.findMany({
          where: { organizationId: auth.organizationId, ...(bf ? { branchId: bf } : {}) },
          include: { variant: { select: { lowStockThreshold: true } } },
        }),
      ]);

      const salesTotal = todaySales.reduce((s, row) => s + bigIntToNumber(row.total), 0);
      const methodMap = new Map<string, number>();
      for (const p of todayPayments) {
        methodMap.set(p.method, (methodMap.get(p.method) ?? 0) + bigIntToNumber(p.amount));
      }
      const byPaymentMethod = [...methodMap.entries()].map(([method, amount]) => ({
        method,
        amount,
      }));
      const customerReceivable = customers.reduce((s, c) => s + bigIntToNumber(c.balance), 0);
      const lowStockCount = invRows.filter(
        (r) =>
          r.variant.lowStockThreshold !== null &&
          decimalToMilli(r.quantity) <= decimalToMilli(r.variant.lowStockThreshold),
      ).length;

      let estimatedProfit: number | undefined;
      if (auth.permissions.has('report.profit')) {
        const p = await this.profitReportInTx(tx, auth, todayDate, todayDate, branchId);
        estimatedProfit = p.estimatedProfit;
      }

      return {
        generatedAt: new Date().toISOString(),
        businessDate: businessDateStr,
        salesTotal,
        salesCount: todaySales.length,
        byPaymentMethod,
        ...(estimatedProfit !== undefined ? { estimatedProfit } : {}),
        lowStockCount,
        customerReceivable,
        unverifiedPayments,
        openCashSessions,
        devicesPending,
        openConflicts,
        pendingQuarantine,
      };
    });
  }

  async expensesReport(auth: AuthContext, range: ReportRange) {
    const { fromDate, toDate } = this.assertValidRange(range.from, range.to);
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, range.branchId);
      const [expenses, devicesPending] = await Promise.all([
        tx.expense.findMany({
          where: {
            organizationId: auth.organizationId,
            voidedAt: null,
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
          include: { category: { select: { name: true } } },
        }),
        this.devicesPendingCount(tx, auth.organizationId, range.branchId),
      ]);
      const byCat = new Map<
        string,
        { categoryId: string; categoryName: string; count: number; total: number }
      >();
      for (const e of expenses) {
        const cur = byCat.get(e.categoryId) ?? {
          categoryId: e.categoryId,
          categoryName: e.category.name,
          count: 0,
          total: 0,
        };
        cur.count += 1;
        cur.total += bigIntToNumber(e.amount);
        byCat.set(e.categoryId, cur);
      }
      return {
        generatedAt: new Date().toISOString(),
        devicesPending,
        total: expenses.reduce((s, e) => s + bigIntToNumber(e.amount), 0),
        rows: [...byCat.values()],
      };
    });
  }

  async customerBalances(auth: AuthContext) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const [rows, devicesPending] = await Promise.all([
        tx.customer.findMany({
          where: { organizationId: auth.organizationId, deletedAt: null, balance: { not: 0n } },
          orderBy: { balance: 'desc' },
        }),
        this.devicesPendingCount(tx, auth.organizationId),
      ]);
      return {
        generatedAt: new Date().toISOString(),
        devicesPending,
        totalReceivable: rows.reduce((s, r) => s + bigIntToNumber(r.balance), 0),
        rows: rows.map((r) => ({
          id: r.id,
          name: r.name,
          phone: r.phone,
          creditLimit: bigIntToNullableNumber(r.creditLimit),
          balance: bigIntToNumber(r.balance),
        })),
      };
    });
  }

  async supplierBalances(auth: AuthContext) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const [rows, devicesPending] = await Promise.all([
        tx.supplier.findMany({
          where: { organizationId: auth.organizationId, deletedAt: null, balance: { not: 0n } },
          orderBy: { balance: 'desc' },
        }),
        this.devicesPendingCount(tx, auth.organizationId),
      ]);
      return {
        generatedAt: new Date().toISOString(),
        devicesPending,
        totalPayable: rows.reduce((s, r) => s + bigIntToNumber(r.balance), 0),
        rows: rows.map((r) => ({
          id: r.id,
          name: r.name,
          phone: r.phone,
          balance: bigIntToNumber(r.balance),
        })),
      };
    });
  }

  async cashSessionsReport(auth: AuthContext, range: ReportRange) {
    const { fromDate, toDate } = this.assertValidRange(range.from, range.to);
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, range.branchId);
      const [rows, devicesPending] = await Promise.all([
        tx.cashSession.findMany({
          where: {
            organizationId: auth.organizationId,
            businessDate: { gte: fromDate, lte: toDate },
            ...(bf ? { branchId: bf } : {}),
          },
          orderBy: { occurredAt: 'desc' },
        }),
        this.devicesPendingCount(tx, auth.organizationId, range.branchId),
      ]);
      return {
        generatedAt: new Date().toISOString(),
        devicesPending,
        rows: rows.map((s) => ({
          id: s.id,
          branchId: s.branchId,
          status: s.status,
          businessDate: isoDateOnly(s.businessDate),
          openingFloat: bigIntToNumber(s.openingFloat),
          expectedAmount: bigIntToNullableNumber(s.expectedAmount),
          countedAmount: bigIntToNullableNumber(s.countedAmount),
          difference: bigIntToNullableNumber(s.difference),
        })),
      };
    });
  }
}
