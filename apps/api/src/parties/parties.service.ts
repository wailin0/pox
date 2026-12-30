import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { conflict, forbidden, notFound } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  bigIntToNullableNumber,
  bigIntToNumber,
  formatBusinessDate,
  isoDateOnly,
  parseBusinessDate,
} from '../sync/sync.types.js';

@Injectable()
export class PartiesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Customers
  // -------------------------------------------------------------------------

  async listCustomers(auth: AuthContext, query: ListQuery & { q?: string | undefined }) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const q = query.q?.trim();
      const rows = await tx.customer.findMany({
        where: {
          organizationId: auth.organizationId,
          deletedAt: null,
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { phone: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: { addresses: { where: { deletedAt: null } } },
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          note: c.note,
          creditLimit: bigIntToNullableNumber(c.creditLimit),
          balance: bigIntToNumber(c.balance),
          version: c.version,
          addresses: c.addresses.map((a) => ({ id: a.id, label: a.label, address: a.address })),
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getCustomer(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const c = await tx.customer.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
        include: { addresses: { where: { deletedAt: null } } },
      });
      if (!c) throw notFound('Customer not found');
      return {
        id: c.id,
        name: c.name,
        phone: c.phone,
        note: c.note,
        creditLimit: bigIntToNullableNumber(c.creditLimit),
        balance: bigIntToNumber(c.balance),
        version: c.version,
        addresses: c.addresses.map((a) => ({ id: a.id, label: a.label, address: a.address })),
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      };
    });
  }

  async createCustomer(
    auth: AuthContext,
    input: {
      name: string;
      phone?: string | null | undefined;
      note?: string | null | undefined;
      creditLimit?: number | null | undefined;
      addresses?:
        | Array<{ id?: string | undefined; label?: string | null | undefined; address: string }>
        | undefined;
    },
    ip: string,
  ) {
    if (
      input.creditLimit !== undefined &&
      input.creditLimit !== null &&
      !auth.permissions.has('customer.credit.manage')
    ) {
      throw forbidden('Missing customer.credit.manage permission');
    }
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const warnings: Array<{ code: string }> = [];
      if (input.phone) {
        const dup = await tx.customer.findFirst({
          where: { organizationId: auth.organizationId, phone: input.phone, deletedAt: null },
          select: { id: true },
        });
        if (dup) warnings.push({ code: 'POSSIBLE_DUPLICATE' });
      }
      const id = uuidv7();
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const c = await tx.customer.create({
        data: {
          id,
          organizationId: auth.organizationId,
          name: input.name,
          phone: input.phone ?? null,
          note: input.note ?? null,
          creditLimit:
            input.creditLimit !== undefined && input.creditLimit !== null
              ? BigInt(input.creditLimit)
              : null,
          balance: 0n,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      const changeEntries: Array<{ entityType: string; entityId: string; action: 'UPSERT' }> = [
        { entityType: 'customer', entityId: id, action: 'UPSERT' },
      ];
      for (const a of input.addresses ?? []) {
        const addrId = a.id ?? uuidv7();
        await tx.customerAddress.create({
          data: {
            id: addrId,
            organizationId: auth.organizationId,
            customerId: id,
            label: a.label ?? null,
            address: a.address,
            version: 1,
            createdBy: auth.memberId,
            updatedBy: auth.memberId,
            updatedAt: now,
            lastSeq: seq,
          },
        });
        changeEntries.push({ entityType: 'customer_address', entityId: addrId, action: 'UPSERT' });
      }
      await this.changes.record(tx, auth.organizationId, seq, changeEntries);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'customer.create',
        entityType: 'customer',
        entityId: id,
        ip,
      });
      return {
        id: c.id,
        name: c.name,
        phone: c.phone,
        note: c.note,
        creditLimit: bigIntToNullableNumber(c.creditLimit),
        balance: 0,
        version: c.version,
        warnings,
      };
    });
  }

  async updateCustomer(
    auth: AuthContext,
    id: string,
    input: {
      version: number;
      name?: string | undefined;
      phone?: string | null | undefined;
      note?: string | null | undefined;
      creditLimit?: number | null | undefined;
    },
    ip: string,
  ) {
    if (input.creditLimit !== undefined && !auth.permissions.has('customer.credit.manage')) {
      throw forbidden('Missing customer.credit.manage permission');
    }
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.customer.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Customer not found');
      if (before.version !== input.version) throw conflict('VERSION_CONFLICT');
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const after = await tx.customer.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.creditLimit !== undefined
            ? { creditLimit: input.creditLimit !== null ? BigInt(input.creditLimit) : null }
            : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'customer', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'customer.update',
        entityType: 'customer',
        entityId: id,
        ip,
      });
      return {
        id: after.id,
        name: after.name,
        phone: after.phone,
        note: after.note,
        creditLimit: bigIntToNullableNumber(after.creditLimit),
        balance: bigIntToNumber(after.balance),
        version: after.version,
      };
    });
  }

  async deleteCustomer(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const row = await tx.customer.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!row) throw notFound('Customer not found');
      if (row.balance !== 0n) {
        throw conflict('BALANCE_NOT_ZERO', 'Cannot delete a customer with a non-zero balance');
      }
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.customer.update({
        where: { id },
        data: {
          deletedAt: now,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'customer', entityId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'customer.delete',
        entityType: 'customer',
        entityId: id,
        ip,
      });
    });
  }

  async adjustCustomerBalance(
    auth: AuthContext,
    customerId: string,
    input: {
      type: 'OPENING' | 'ADJUSTMENT';
      amount: number;
      reason: string;
      branchId?: string | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const customer = await tx.customer.findFirst({
        where: { id: customerId, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!customer) throw notFound('Customer not found');
      const branch = input.branchId
        ? await tx.branch.findFirst({
            where: { id: input.branchId, organizationId: auth.organizationId },
          })
        : await tx.branch.findFirst({
            where: { organizationId: auth.organizationId, deletedAt: null },
          });
      if (!branch) throw notFound('Branch not found');

      const now = new Date();
      const entryId = uuidv7();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.customerTransaction.create({
        data: {
          id: entryId,
          organizationId: auth.organizationId,
          branchId: branch.id,
          createdBy: auth.memberId,
          occurredAt: now,
          businessDate: parseBusinessDate(formatBusinessDate(now, branch.timeZone)),
          opId: uuidv7(),
          customerId,
          type: input.type,
          amount: BigInt(input.amount),
          reason: input.reason,
        },
      });
      const updated = await tx.customer.update({
        where: { id: customerId },
        data: { balance: { increment: BigInt(input.amount) }, lastSeq: seq, updatedAt: now },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        {
          entityType: 'customer_transaction',
          entityId: entryId,
          branchId: branch.id,
          action: 'UPSERT',
        },
        { entityType: 'customer', entityId: customerId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'customer.adjust_balance',
        entityType: 'customer',
        entityId: customerId,
        after: { amount: input.amount, type: input.type, reason: input.reason },
        ip,
      });
      return { id: entryId, customerId, balance: bigIntToNumber(updated.balance) };
    });
  }

  async listCustomerTransactions(auth: AuthContext, customerId: string, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const cust = await tx.customer.findFirst({
        where: { id: customerId, organizationId: auth.organizationId },
        select: { id: true },
      });
      if (!cust) throw notFound('Customer not found');
      const rows = await tx.customerTransaction.findMany({
        where: { organizationId: auth.organizationId, customerId },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          branchId: r.branchId,
          type: r.type,
          amount: bigIntToNumber(r.amount),
          refType: r.refType,
          refId: r.refId,
          reason: r.reason,
          occurredAt: r.occurredAt.toISOString(),
          businessDate: isoDateOnly(r.businessDate),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Suppliers
  // -------------------------------------------------------------------------

  async listSuppliers(auth: AuthContext, query: ListQuery & { q?: string | undefined }) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const q = query.q?.trim();
      const rows = await tx.supplier.findMany({
        where: {
          organizationId: auth.organizationId,
          deletedAt: null,
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { phone: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((s) => ({
          id: s.id,
          name: s.name,
          phone: s.phone,
          note: s.note,
          balance: bigIntToNumber(s.balance),
          version: s.version,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getSupplier(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const s = await tx.supplier.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!s) throw notFound('Supplier not found');
      return {
        id: s.id,
        name: s.name,
        phone: s.phone,
        note: s.note,
        balance: bigIntToNumber(s.balance),
        version: s.version,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      };
    });
  }

  async createSupplier(
    auth: AuthContext,
    input: { name: string; phone?: string | null | undefined; note?: string | null | undefined },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const id = uuidv7();
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const s = await tx.supplier.create({
        data: {
          id,
          organizationId: auth.organizationId,
          name: input.name,
          phone: input.phone ?? null,
          note: input.note ?? null,
          balance: 0n,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'supplier', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'supplier.create',
        entityType: 'supplier',
        entityId: id,
        ip,
      });
      return {
        id: s.id,
        name: s.name,
        phone: s.phone,
        note: s.note,
        balance: 0,
        version: s.version,
      };
    });
  }

  async updateSupplier(
    auth: AuthContext,
    id: string,
    input: {
      version: number;
      name?: string | undefined;
      phone?: string | null | undefined;
      note?: string | null | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.supplier.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Supplier not found');
      if (before.version !== input.version) throw conflict('VERSION_CONFLICT');
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const after = await tx.supplier.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'supplier', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'supplier.update',
        entityType: 'supplier',
        entityId: id,
        ip,
      });
      return {
        id: after.id,
        name: after.name,
        phone: after.phone,
        note: after.note,
        balance: bigIntToNumber(after.balance),
        version: after.version,
      };
    });
  }

  async deleteSupplier(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const row = await tx.supplier.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!row) throw notFound('Supplier not found');
      if (row.balance !== 0n) {
        throw conflict('BALANCE_NOT_ZERO', 'Cannot delete a supplier with a non-zero balance');
      }
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.supplier.update({
        where: { id },
        data: {
          deletedAt: now,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'supplier', entityId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'supplier.delete',
        entityType: 'supplier',
        entityId: id,
        ip,
      });
    });
  }

  async adjustSupplierBalance(
    auth: AuthContext,
    supplierId: string,
    input: {
      type: 'OPENING' | 'ADJUSTMENT';
      amount: number;
      reason: string;
      branchId?: string | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const supplier = await tx.supplier.findFirst({
        where: { id: supplierId, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!supplier) throw notFound('Supplier not found');
      const branch = input.branchId
        ? await tx.branch.findFirst({
            where: { id: input.branchId, organizationId: auth.organizationId },
          })
        : await tx.branch.findFirst({
            where: { organizationId: auth.organizationId, deletedAt: null },
          });
      if (!branch) throw notFound('Branch not found');

      const now = new Date();
      const entryId = uuidv7();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.supplierTransaction.create({
        data: {
          id: entryId,
          organizationId: auth.organizationId,
          branchId: branch.id,
          createdBy: auth.memberId,
          occurredAt: now,
          businessDate: parseBusinessDate(formatBusinessDate(now, branch.timeZone)),
          opId: uuidv7(),
          supplierId,
          type: input.type,
          amount: BigInt(input.amount),
          reason: input.reason,
        },
      });
      const updated = await tx.supplier.update({
        where: { id: supplierId },
        data: { balance: { increment: BigInt(input.amount) }, lastSeq: seq, updatedAt: now },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        {
          entityType: 'supplier_transaction',
          entityId: entryId,
          branchId: branch.id,
          action: 'UPSERT',
        },
        { entityType: 'supplier', entityId: supplierId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'supplier.adjust_balance',
        entityType: 'supplier',
        entityId: supplierId,
        after: { amount: input.amount, type: input.type, reason: input.reason },
        ip,
      });
      return { id: entryId, supplierId, balance: bigIntToNumber(updated.balance) };
    });
  }

  async listSupplierTransactions(auth: AuthContext, supplierId: string, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const sup = await tx.supplier.findFirst({
        where: { id: supplierId, organizationId: auth.organizationId },
        select: { id: true },
      });
      if (!sup) throw notFound('Supplier not found');
      const rows = await tx.supplierTransaction.findMany({
        where: { organizationId: auth.organizationId, supplierId },
        orderBy: { occurredAt: 'desc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((r) => ({
          id: r.id,
          branchId: r.branchId,
          type: r.type,
          amount: bigIntToNumber(r.amount),
          refType: r.refType,
          refId: r.refId,
          reason: r.reason,
          occurredAt: r.occurredAt.toISOString(),
          businessDate: isoDateOnly(r.businessDate),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }
}
