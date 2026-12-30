import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import { isBranchAllowed } from '../common/access.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  bigIntToNullableNumber,
  bigIntToNumber,
  decimalToE4,
  decimalToMilli,
  isoDateOnly,
  parseBusinessDate,
} from '../sync/sync.types.js';

export interface FactFilter extends ListQuery {
  readonly branchId?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

@Injectable()
export class FactsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private branchFilter(auth: AuthContext, requestedBranchId?: string) {
    if (requestedBranchId) {
      return isBranchAllowed(auth, requestedBranchId)
        ? { equals: requestedBranchId }
        : { in: [] as string[] };
    }
    return auth.allowedBranchIds ? { in: [...auth.allowedBranchIds] } : undefined;
  }

  private dateFilter(from?: string, to?: string) {
    if (!from && !to) return undefined;
    return {
      ...(from ? { gte: parseBusinessDate(from) } : {}),
      ...(to ? { lte: parseBusinessDate(to) } : {}),
    };
  }

  async listSales(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const df = this.dateFilter(filter.from, filter.to);
      const rows = await tx.sale.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
          ...(df ? { businessDate: df } : {}),
        },
        include: { items: true, payments: true },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((s) => ({
          id: s.id,
          branchId: s.branchId,
          receiptNumber: s.receiptNumber,
          businessDate: isoDateOnly(s.businessDate),
          occurredAt: s.occurredAt.toISOString(),
          customerId: s.customerId,
          cashSessionId: s.cashSessionId,
          priceType: s.priceType,
          currencyCode: s.currencyCode,
          currencyExponent: s.currencyExponent,
          subtotal: bigIntToNumber(s.subtotal),
          lineDiscountTotal: bigIntToNumber(s.lineDiscountTotal),
          orderDiscountTotal: bigIntToNumber(s.orderDiscountTotal),
          taxTotal: bigIntToNumber(s.taxTotal),
          taxAdded: bigIntToNumber(s.taxAdded),
          roundingAmount: bigIntToNumber(s.roundingAmount),
          total: bigIntToNumber(s.total),
          paidTotal: bigIntToNumber(s.paidTotal),
          creditAmount: bigIntToNumber(s.creditAmount),
          returnStatus: s.returnStatus,
          items: s.items.map((i) => ({
            id: i.id,
            lineNo: i.lineNo,
            variantId: i.variantId,
            productName: i.productName,
            variantName: i.variantName,
            unitName: i.unitName,
            qtyMilli: decimalToMilli(i.quantity),
            unitPrice: bigIntToNumber(i.unitPrice),
            netTotal: bigIntToNumber(i.netTotal),
          })),
          payments: s.payments.map((p) => ({
            id: p.id,
            method: p.method,
            amount: bigIntToNumber(p.amount),
            verificationStatus: p.verificationStatus,
            reference: p.reference,
          })),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getSale(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const s = await tx.sale.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: { items: true, discounts: true, payments: true, returns: true },
      });
      if (!s || !isBranchAllowed(auth, s.branchId)) throw notFound('Sale not found');
      return {
        id: s.id,
        branchId: s.branchId,
        receiptNumber: s.receiptNumber,
        businessDate: isoDateOnly(s.businessDate),
        occurredAt: s.occurredAt.toISOString(),
        customerId: s.customerId,
        cashSessionId: s.cashSessionId,
        subtotal: bigIntToNumber(s.subtotal),
        lineDiscountTotal: bigIntToNumber(s.lineDiscountTotal),
        orderDiscountTotal: bigIntToNumber(s.orderDiscountTotal),
        taxTotal: bigIntToNumber(s.taxTotal),
        taxAdded: bigIntToNumber(s.taxAdded),
        roundingAmount: bigIntToNumber(s.roundingAmount),
        total: bigIntToNumber(s.total),
        paidTotal: bigIntToNumber(s.paidTotal),
        creditAmount: bigIntToNumber(s.creditAmount),
        returnStatus: s.returnStatus,
        receiptSnapshot: s.receiptSnapshot,
        items: s.items.map((i) => ({
          id: i.id,
          lineNo: i.lineNo,
          variantId: i.variantId,
          productName: i.productName,
          variantName: i.variantName,
          unitName: i.unitName,
          qtyMilli: decimalToMilli(i.quantity),
          unitPrice: bigIntToNumber(i.unitPrice),
          grossAmount: bigIntToNumber(i.grossAmount),
          discountAmount: bigIntToNumber(i.discountAmount),
          orderDiscountShare: bigIntToNumber(i.orderDiscountShare),
          taxAmount: bigIntToNumber(i.taxAmount),
          netTotal: bigIntToNumber(i.netTotal),
        })),
        payments: s.payments.map((p) => ({
          id: p.id,
          method: p.method,
          amount: bigIntToNumber(p.amount),
          tendered: bigIntToNullableNumber(p.tendered),
          changeGiven: bigIntToNullableNumber(p.changeGiven),
          verificationStatus: p.verificationStatus,
          reference: p.reference,
        })),
      };
    });
  }

  async listReturns(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const df = this.dateFilter(filter.from, filter.to);
      const rows = await tx.saleReturn.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
          ...(df ? { businessDate: df } : {}),
        },
        include: { items: true, refunds: true },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          branchId: r.branchId,
          originalSaleId: r.originalSaleId,
          returnNumber: r.returnNumber,
          reasonCode: r.reasonCode,
          total: bigIntToNumber(r.total),
          creditReduction: bigIntToNumber(r.creditReduction),
          refundTotal: bigIntToNumber(r.refundTotal),
          occurredAt: r.occurredAt.toISOString(),
          businessDate: isoDateOnly(r.businessDate),
          items: r.items.map((i) => ({
            id: i.id,
            saleItemId: i.saleItemId,
            qtyMilli: decimalToMilli(i.quantity),
            amount: bigIntToNumber(i.amount),
            restock: i.restock,
          })),
          refunds: r.refunds.map((rf) => ({
            id: rf.id,
            method: rf.method,
            amount: bigIntToNumber(rf.amount),
            verificationStatus: rf.verificationStatus,
          })),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getReturn(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const r = await tx.saleReturn.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: { items: true, refunds: true },
      });
      if (!r || !isBranchAllowed(auth, r.branchId)) throw notFound('Sale return not found');
      return {
        id: r.id,
        branchId: r.branchId,
        originalSaleId: r.originalSaleId,
        returnNumber: r.returnNumber,
        reasonCode: r.reasonCode,
        note: r.note,
        total: bigIntToNumber(r.total),
        creditReduction: bigIntToNumber(r.creditReduction),
        refundTotal: bigIntToNumber(r.refundTotal),
        occurredAt: r.occurredAt.toISOString(),
        businessDate: isoDateOnly(r.businessDate),
      };
    });
  }

  async listRefunds(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const df = this.dateFilter(filter.from, filter.to);
      const rows = await tx.refund.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
          ...(df ? { businessDate: df } : {}),
        },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          branchId: r.branchId,
          saleReturnId: r.saleReturnId,
          method: r.method,
          amount: bigIntToNumber(r.amount),
          verificationStatus: r.verificationStatus,
          reference: r.reference,
          occurredAt: r.occurredAt.toISOString(),
          businessDate: isoDateOnly(r.businessDate),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async listInventory(auth: AuthContext, filter: FactFilter & { lowStock?: boolean | undefined }) {
    const canSeeCost = auth.permissions.has('report.profit');
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const rows = await tx.inventory.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
        },
        include: {
          variant: {
            include: { product: { select: { name: true, nameAlt: true } } },
          },
        },
        orderBy: { id: 'asc' },
      });
      const filtered = filter.lowStock
        ? rows.filter((r) => {
            const thresh = r.variant.lowStockThreshold;
            if (thresh === null) return false;
            return decimalToMilli(r.quantity) <= decimalToMilli(thresh);
          })
        : rows;
      const page = paginate(filtered, filter);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          variantId: r.variantId,
          branchId: r.branchId,
          productName: r.variant.product.name,
          variantName: r.variant.name,
          sku: r.variant.sku,
          qtyMilli: decimalToMilli(r.quantity),
          lowStockThresholdMilli:
            r.variant.lowStockThreshold !== null
              ? decimalToMilli(r.variant.lowStockThreshold)
              : null,
          ...(canSeeCost ? { averageCostE4: decimalToE4(r.averageCost) } : {}),
          updatedAt: r.updatedAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async listInventoryMovements(
    auth: AuthContext,
    filter: FactFilter & { variantId?: string | undefined },
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const df = this.dateFilter(filter.from, filter.to);
      const rows = await tx.inventoryMovement.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
          ...(df ? { businessDate: df } : {}),
          ...(filter.variantId ? { variantId: filter.variantId } : {}),
        },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((m) => ({
          id: m.id,
          branchId: m.branchId,
          variantId: m.variantId,
          qtyMilli: decimalToMilli(m.quantity),
          type: m.type,
          refType: m.refType,
          refId: m.refId,
          reason: m.reason,
          occurredAt: m.occurredAt.toISOString(),
          businessDate: isoDateOnly(m.businessDate),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async listStockTransfers(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.stockTransfer.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        include: { items: true },
        orderBy: { createdAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((t) => ({
          id: t.id,
          fromBranchId: t.fromBranchId,
          toBranchId: t.toBranchId,
          status: t.status,
          sentAt: t.sentAt?.toISOString() ?? null,
          receivedAt: t.receivedAt?.toISOString() ?? null,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async listPurchases(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const rows = await tx.purchase.findMany({
        where: {
          organizationId: auth.organizationId,
          deletedAt: null,
          ...(bf ? { branchId: bf } : {}),
        },
        include: {
          items: true,
          receipts: true,
          payments: true,
          supplier: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((p) => ({
          id: p.id,
          branchId: p.branchId,
          supplierId: p.supplierId,
          supplierName: p.supplier.name,
          purchaseNumber: p.purchaseNumber,
          status: p.status,
          orderedAt: p.orderedAt?.toISOString() ?? null,
          total: bigIntToNumber(p.total),
          note: p.note,
          version: p.version,
          items: p.items.map((i) => ({
            id: i.id,
            variantId: i.variantId,
            orderedQuantityMilli: decimalToMilli(i.orderedQuantity),
            receivedQuantityMilli: decimalToMilli(i.receivedQuantity),
            unitCost: bigIntToNumber(i.unitCost),
            lineTotal: bigIntToNumber(i.lineTotal),
          })),
          receiptsCount: p.receipts.length,
          paidTotal: p.payments.reduce((s, pay) => s + bigIntToNumber(pay.amount), 0),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getPurchase(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const p = await tx.purchase.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
        include: { items: true, receipts: { include: { items: true } }, payments: true },
      });
      if (!p || !isBranchAllowed(auth, p.branchId)) throw notFound('Purchase not found');
      return {
        id: p.id,
        branchId: p.branchId,
        supplierId: p.supplierId,
        purchaseNumber: p.purchaseNumber,
        status: p.status,
        total: bigIntToNumber(p.total),
        note: p.note,
        version: p.version,
        items: p.items.map((i) => ({
          id: i.id,
          variantId: i.variantId,
          orderedQuantityMilli: decimalToMilli(i.orderedQuantity),
          receivedQuantityMilli: decimalToMilli(i.receivedQuantity),
          unitCost: bigIntToNumber(i.unitCost),
          lineTotal: bigIntToNumber(i.lineTotal),
        })),
        receipts: p.receipts.map((r) => ({
          id: r.id,
          occurredAt: r.occurredAt.toISOString(),
          note: r.note,
        })),
        payments: p.payments.map((pay) => ({
          id: pay.id,
          method: pay.method,
          amount: bigIntToNumber(pay.amount),
          occurredAt: pay.occurredAt.toISOString(),
        })),
      };
    });
  }

  async listExpenses(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const df = this.dateFilter(filter.from, filter.to);
      const rows = await tx.expense.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
          ...(df ? { businessDate: df } : {}),
        },
        include: { category: { select: { name: true, nameAlt: true } } },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((e) => ({
          id: e.id,
          branchId: e.branchId,
          categoryId: e.categoryId,
          categoryName: e.category.name,
          amount: bigIntToNumber(e.amount),
          method: e.method,
          note: e.note,
          voidedAt: e.voidedAt?.toISOString() ?? null,
          voidReason: e.voidReason,
          occurredAt: e.occurredAt.toISOString(),
          businessDate: isoDateOnly(e.businessDate),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async listExpenseCategories(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.expenseCategory.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((c) => ({
          id: c.id,
          name: c.name,
          nameAlt: c.nameAlt,
          isActive: c.isActive,
          version: c.version,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async createExpenseCategory(
    auth: AuthContext,
    input: { name: string; nameAlt?: string | null | undefined; isActive?: boolean | undefined },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const id = uuidv7();
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const row = await tx.expenseCategory.create({
        data: {
          id,
          organizationId: auth.organizationId,
          name: input.name,
          nameAlt: input.nameAlt ?? null,
          isActive: input.isActive ?? true,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'expense_category', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'expense_category.create',
        entityType: 'expense_category',
        entityId: id,
        ip,
      });
      return {
        id: row.id,
        name: row.name,
        nameAlt: row.nameAlt,
        isActive: row.isActive,
        version: row.version,
      };
    });
  }

  async updateExpenseCategory(
    auth: AuthContext,
    id: string,
    input: {
      version: number;
      name?: string | undefined;
      nameAlt?: string | null | undefined;
      isActive?: boolean | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.expenseCategory.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Expense category not found');
      if (before.version !== input.version) throw conflict('VERSION_CONFLICT');
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const after = await tx.expenseCategory.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.nameAlt !== undefined ? { nameAlt: input.nameAlt } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'expense_category', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'expense_category.update',
        entityType: 'expense_category',
        entityId: id,
        ip,
      });
      return {
        id: after.id,
        name: after.name,
        nameAlt: after.nameAlt,
        isActive: after.isActive,
        version: after.version,
      };
    });
  }

  async listCashSessions(auth: AuthContext, filter: FactFilter) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const bf = this.branchFilter(auth, filter.branchId);
      const df = this.dateFilter(filter.from, filter.to);
      const rows = await tx.cashSession.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(bf ? { branchId: bf } : {}),
          ...(df ? { businessDate: df } : {}),
        },
        include: { movements: true },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, filter);
      return {
        items: page.items.map((s) => ({
          id: s.id,
          branchId: s.branchId,
          deviceId: s.deviceId,
          status: s.status,
          openingFloat: bigIntToNumber(s.openingFloat),
          expectedAmount: bigIntToNullableNumber(s.expectedAmount),
          countedAmount: bigIntToNullableNumber(s.countedAmount),
          difference: bigIntToNullableNumber(s.difference),
          occurredAt: s.occurredAt.toISOString(),
          closedAt: s.closedAt?.toISOString() ?? null,
          businessDate: isoDateOnly(s.businessDate),
          movements: s.movements.map((m) => ({
            id: m.id,
            type: m.type,
            amount: bigIntToNumber(m.amount),
            note: m.note,
            occurredAt: m.occurredAt.toISOString(),
          })),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getCashSession(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const s = await tx.cashSession.findFirst({
        where: { id, organizationId: auth.organizationId },
        include: { movements: true },
      });
      if (!s || !isBranchAllowed(auth, s.branchId)) throw notFound('Cash session not found');
      return {
        id: s.id,
        branchId: s.branchId,
        deviceId: s.deviceId,
        status: s.status,
        openingFloat: bigIntToNumber(s.openingFloat),
        expectedAmount: bigIntToNullableNumber(s.expectedAmount),
        countedAmount: bigIntToNullableNumber(s.countedAmount),
        difference: bigIntToNullableNumber(s.difference),
        note: s.note,
        occurredAt: s.occurredAt.toISOString(),
        closedAt: s.closedAt?.toISOString() ?? null,
        businessDate: isoDateOnly(s.businessDate),
        movements: s.movements.map((m) => ({
          id: m.id,
          type: m.type,
          amount: bigIntToNumber(m.amount),
          refType: m.refType,
          refId: m.refId,
          note: m.note,
          occurredAt: m.occurredAt.toISOString(),
        })),
      };
    });
  }
}
