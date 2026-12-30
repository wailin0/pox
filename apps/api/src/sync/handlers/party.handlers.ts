import type { OperationPayload } from '@pos/validation';
import type { ChangeEntry } from '../../change/change-recorder.service.js';
import { mergeFields } from '../field-merge.js';
import {
  hasPermissionWithApprover,
  memberHasPermission,
  type MemberBranchAccess,
} from '../sync-permissions.js';
import {
  applied,
  blocked,
  parseBusinessDate,
  rejected,
  type HandlerOutcome,
  type PendingConflict,
  type SyncOpContext,
} from '../sync.types.js';

export async function handleCustomerCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'customer.create'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];

  if (!memberHasPermission(access, 'customer.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'customer',
      entityId: payload.customer.id,
      branchId,
      details: { permission: 'customer.manage', actorMemberId },
    });
  }

  // Scenario AU / CONFLICT_RESOLUTION §4:
  // If creditLimit is supplied by an actor lacking customer.credit.manage, store 0 (no credit) and flag.
  let storedCreditLimit: bigint | null =
    payload.customer.creditLimit !== undefined && payload.customer.creditLimit !== null
      ? BigInt(payload.customer.creditLimit)
      : null;

  if (
    payload.customer.creditLimit !== undefined &&
    payload.customer.creditLimit !== null &&
    payload.customer.creditLimit > 0 &&
    !memberHasPermission(access, 'customer.credit.manage')
  ) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'WARNING',
      entityType: 'customer',
      entityId: payload.customer.id,
      branchId,
      details: {
        permission: 'customer.credit.manage',
        field: 'creditLimit',
        refused: payload.customer.creditLimit,
        stored: 0,
      },
    });
    storedCreditLimit = 0n;
  }

  // Duplicate phone detection (CONFLICT_RESOLUTION §4 -> POSSIBLE_DUPLICATE).
  if (payload.customer.phone) {
    const dupPhone = await tx.customer.findFirst({
      where: { organizationId, phone: payload.customer.phone, deletedAt: null },
      select: { id: true, name: true },
    });
    if (dupPhone && dupPhone.id !== payload.customer.id) {
      conflicts.push({
        type: 'POSSIBLE_DUPLICATE',
        severity: 'INFO',
        entityType: 'customer',
        entityId: payload.customer.id,
        branchId,
        details: {
          phone: payload.customer.phone,
          existingCustomerId: dupPhone.id,
          existingName: dupPhone.name,
        },
      });
    }
  }

  const existing = await tx.customer.findFirst({
    where: { id: payload.customer.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      name: existing.name,
      phone: existing.phone,
      note: existing.note,
      creditLimit: existing.creditLimit !== null ? Number(existing.creditLimit) : null,
      balance: Number(existing.balance),
      version: existing.version,
      lastSeq: Number(existing.lastSeq ?? seq),
    });
  }

  const created = await tx.customer.create({
    data: {
      id: payload.customer.id,
      organizationId,
      name: payload.customer.name,
      phone: payload.customer.phone ?? null,
      note: payload.customer.note ?? null,
      creditLimit: storedCreditLimit,
      balance: 0n,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  changes.push({ entityType: 'customer', entityId: created.id, action: 'UPSERT' });

  for (const addr of payload.addresses ?? []) {
    await tx.customerAddress.create({
      data: {
        id: addr.id,
        organizationId,
        customerId: created.id,
        label: addr.label ?? null,
        address: addr.address,
        version: 1,
        createdBy: actorMemberId,
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'customer_address', entityId: addr.id, action: 'UPSERT' });
  }

  return applied(changes, conflicts, {
    id: created.id,
    name: created.name,
    phone: created.phone,
    note: created.note,
    creditLimit: created.creditLimit !== null ? Number(created.creditLimit) : null,
    balance: Number(created.balance),
    version: created.version,
    lastSeq: Number(seq),
  });
}

export async function handleCustomerUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'customer.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'customer.manage')) {
    return rejected('FORBIDDEN', 'Missing customer.manage permission');
  }
  if (
    payload.changes.creditLimit !== undefined &&
    !memberHasPermission(access, 'customer.credit.manage')
  ) {
    return rejected('FORBIDDEN', 'Missing customer.credit.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.customer.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Customer ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'customer',
          entityId: row.id,
          details: { reason: 'DELETED', refused: payload.changes },
        },
      ],
      { id: row.id, deletedAt: row.deletedAt.toISOString(), version: row.version },
    );
  }
  const merged = mergeFields({
    entityType: 'customer',
    entityId: row.id,
    current: {
      name: row.name,
      phone: row.phone,
      note: row.note,
      creditLimit: row.creditLimit !== null ? Number(row.creditLimit) : null,
    },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
    appendOnClash: ['note'],
  });
  let updated = row;
  const changes: ChangeEntry[] = [];
  if (merged.changed) {
    updated = await tx.customer.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.name !== undefined ? { name: merged.updates.name as string } : {}),
        ...(merged.updates.phone !== undefined
          ? { phone: merged.updates.phone as string | null }
          : {}),
        ...(merged.updates.note !== undefined
          ? { note: merged.updates.note as string | null }
          : {}),
        ...(merged.updates.creditLimit !== undefined
          ? {
              creditLimit:
                merged.updates.creditLimit !== null
                  ? BigInt(merged.updates.creditLimit as number)
                  : null,
            }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'customer', entityId: updated.id, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    name: updated.name,
    phone: updated.phone,
    note: updated.note,
    creditLimit: updated.creditLimit !== null ? Number(updated.creditLimit) : null,
    balance: Number(updated.balance),
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handleCustomerDelete(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'customer.delete'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'customer.manage')) {
    return rejected('FORBIDDEN', 'Missing customer.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.customer.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Customer ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied([], [], {
      id: row.id,
      deletedAt: row.deletedAt.toISOString(),
      version: row.version,
    });
  }
  const updated = await tx.customer.update({
    where: { id: row.id },
    data: {
      deletedAt: occurredAt,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'customer', entityId: row.id, action: 'DELETE' }], [], {
    id: updated.id,
    deletedAt: updated.deletedAt?.toISOString(),
    version: updated.version,
  });
}

export async function handleCustomerRecordPayment(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'customer.recordPayment'>,
): Promise<HandlerOutcome> {
  const {
    tx,
    organizationId,
    branchId,
    deviceId,
    opId,
    seq,
    actorMemberId,
    occurredAt,
    businessDate,
  } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];

  if (!memberHasPermission(access, 'customer.payment.receive')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'customer_payment',
      entityId: payload.payment.id,
      branchId,
      details: { permission: 'customer.payment.receive', actorMemberId },
    });
  }
  const customer = await tx.customer.findFirst({
    where: { id: payload.payment.customerId, organizationId },
  });
  if (!customer) return blocked(`Customer ${payload.payment.customerId} not found`);

  if (payload.payment.cashSessionId) {
    const session = await tx.cashSession.findFirst({
      where: { id: payload.payment.cashSessionId, organizationId },
    });
    if (!session) return blocked(`Cash session ${payload.payment.cashSessionId} not found`);
    if (session.status === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: session.id,
        branchId,
        details: { refType: 'CUSTOMER_PAYMENT', refId: payload.payment.id },
      });
    }
  }

  await tx.customerPayment.create({
    data: {
      id: payload.payment.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      customerId: customer.id,
      method: payload.payment.method,
      amount: BigInt(payload.payment.amount),
      verificationStatus: payload.payment.verificationStatus,
      reference: payload.payment.reference ?? null,
      cashSessionId: payload.payment.cashSessionId ?? null,
      note: payload.payment.note ?? null,
    },
  });
  changes.push({
    entityType: 'customer_payment',
    entityId: payload.payment.id,
    branchId,
    action: 'UPSERT',
  });

  // Payment reduces what the customer owes (negative amount in ledger).
  const delta = -BigInt(payload.payment.amount);
  await tx.customerTransaction.create({
    data: {
      id: payload.ledgerId,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      customerId: customer.id,
      type: 'PAYMENT',
      amount: delta,
      refType: 'CUSTOMER_PAYMENT',
      refId: payload.payment.id,
    },
  });
  changes.push({
    entityType: 'customer_transaction',
    entityId: payload.ledgerId,
    branchId,
    action: 'UPSERT',
  });

  const updatedCustomer = await tx.customer.update({
    where: { id: customer.id },
    data: {
      balance: { increment: delta },
      deletedAt: null,
      lastSeq: seq,
      updatedAt: occurredAt,
    },
  });
  changes.push({ entityType: 'customer', entityId: customer.id, action: 'UPSERT' });

  if (
    payload.cashMovementId &&
    payload.payment.cashSessionId &&
    payload.payment.method === 'CASH'
  ) {
    await tx.cashMovement.create({
      data: {
        id: payload.cashMovementId,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate,
        opId,
        cashSessionId: payload.payment.cashSessionId,
        type: 'CUSTOMER_PAYMENT',
        amount: BigInt(payload.payment.amount),
        refType: 'CUSTOMER_PAYMENT',
        refId: payload.payment.id,
        note: payload.payment.note ?? null,
      },
    });
    changes.push({
      entityType: 'cash_movement',
      entityId: payload.cashMovementId,
      branchId,
      action: 'UPSERT',
    });
  }

  return applied(changes, conflicts, {
    id: payload.payment.id,
    customerId: customer.id,
    balance: Number(updatedCustomer.balance),
  });
}

export async function handleCustomerAdjustBalance(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'customer.adjustBalance'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, seq, actorMemberId } = ctx;
  const conflicts: PendingConflict[] = [];

  const allowed = await hasPermissionWithApprover(
    tx,
    organizationId,
    branchId,
    access,
    ['ledger.adjust'],
    payload.approvedByMemberId,
  );
  if (!allowed) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'customer_transaction',
      entityId: payload.entry.id,
      branchId,
      details: { permission: 'ledger.adjust', actorMemberId },
    });
  }

  const customer = await tx.customer.findFirst({
    where: { id: payload.entry.customerId, organizationId },
  });
  if (!customer) return blocked(`Customer ${payload.entry.customerId} not found`);

  const amount = BigInt(payload.entry.amount);
  const occurred = new Date(payload.entry.occurredAt);
  await tx.customerTransaction.create({
    data: {
      id: payload.entry.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt: occurred,
      businessDate: parseBusinessDate(payload.entry.businessDate),
      opId,
      customerId: customer.id,
      type: payload.entry.type,
      amount,
      reason: payload.entry.reason,
      approvedBy: payload.approvedByMemberId ?? null,
    },
  });
  const updatedCustomer = await tx.customer.update({
    where: { id: customer.id },
    data: { balance: { increment: amount }, lastSeq: seq, updatedAt: occurred },
  });

  return applied(
    [
      {
        entityType: 'customer_transaction',
        entityId: payload.entry.id,
        branchId,
        action: 'UPSERT',
      },
      { entityType: 'customer', entityId: customer.id, action: 'UPSERT' },
    ],
    conflicts,
    { id: payload.entry.id, customerId: customer.id, balance: Number(updatedCustomer.balance) },
  );
}

export async function handleSupplierCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'supplier.create'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  if (!memberHasPermission(access, 'supplier.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'supplier',
      entityId: payload.supplier.id,
      branchId,
      details: { permission: 'supplier.manage', actorMemberId },
    });
  }
  if (payload.supplier.phone) {
    const dupPhone = await tx.supplier.findFirst({
      where: { organizationId, phone: payload.supplier.phone, deletedAt: null },
      select: { id: true, name: true },
    });
    if (dupPhone && dupPhone.id !== payload.supplier.id) {
      conflicts.push({
        type: 'POSSIBLE_DUPLICATE',
        severity: 'INFO',
        entityType: 'supplier',
        entityId: payload.supplier.id,
        branchId,
        details: { phone: payload.supplier.phone, existingSupplierId: dupPhone.id },
      });
    }
  }
  const existing = await tx.supplier.findFirst({
    where: { id: payload.supplier.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      name: existing.name,
      balance: Number(existing.balance),
      version: existing.version,
    });
  }
  const created = await tx.supplier.create({
    data: {
      id: payload.supplier.id,
      organizationId,
      name: payload.supplier.name,
      phone: payload.supplier.phone ?? null,
      note: payload.supplier.note ?? null,
      balance: 0n,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'supplier', entityId: created.id, action: 'UPSERT' }], conflicts, {
    id: created.id,
    name: created.name,
    phone: created.phone,
    note: created.note,
    balance: Number(created.balance),
    version: created.version,
    lastSeq: Number(seq),
  });
}

export async function handleSupplierUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'supplier.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'supplier.manage')) {
    return rejected('FORBIDDEN', 'Missing supplier.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.supplier.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Supplier ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'supplier',
          entityId: row.id,
          details: { reason: 'DELETED', refused: payload.changes },
        },
      ],
      { id: row.id, deletedAt: row.deletedAt.toISOString(), version: row.version },
    );
  }
  const merged = mergeFields({
    entityType: 'supplier',
    entityId: row.id,
    current: { name: row.name, phone: row.phone, note: row.note },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
    appendOnClash: ['note'],
  });
  let updated = row;
  const changes: ChangeEntry[] = [];
  if (merged.changed) {
    updated = await tx.supplier.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.name !== undefined ? { name: merged.updates.name as string } : {}),
        ...(merged.updates.phone !== undefined
          ? { phone: merged.updates.phone as string | null }
          : {}),
        ...(merged.updates.note !== undefined
          ? { note: merged.updates.note as string | null }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'supplier', entityId: updated.id, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    name: updated.name,
    phone: updated.phone,
    note: updated.note,
    balance: Number(updated.balance),
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handleSupplierDelete(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'supplier.delete'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'supplier.manage')) {
    return rejected('FORBIDDEN', 'Missing supplier.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.supplier.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Supplier ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied([], [], {
      id: row.id,
      deletedAt: row.deletedAt.toISOString(),
      version: row.version,
    });
  }
  const updated = await tx.supplier.update({
    where: { id: row.id },
    data: {
      deletedAt: occurredAt,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'supplier', entityId: row.id, action: 'DELETE' }], [], {
    id: updated.id,
    deletedAt: updated.deletedAt?.toISOString(),
    version: updated.version,
  });
}

export async function handleSupplierRecordPayment(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'supplier.recordPayment'>,
): Promise<HandlerOutcome> {
  const {
    tx,
    organizationId,
    branchId,
    deviceId,
    opId,
    seq,
    actorMemberId,
    occurredAt,
    businessDate,
  } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];

  if (!memberHasPermission(access, 'supplier.payment.record')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'supplier_payment',
      entityId: payload.payment.id,
      branchId,
      details: { permission: 'supplier.payment.record', actorMemberId },
    });
  }
  const supplier = await tx.supplier.findFirst({
    where: { id: payload.payment.supplierId, organizationId },
  });
  if (!supplier) return blocked(`Supplier ${payload.payment.supplierId} not found`);

  if (payload.payment.cashSessionId) {
    const session = await tx.cashSession.findFirst({
      where: { id: payload.payment.cashSessionId, organizationId },
    });
    if (!session) return blocked(`Cash session ${payload.payment.cashSessionId} not found`);
    if (session.status === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: session.id,
        branchId,
        details: { refType: 'SUPPLIER_PAYMENT', refId: payload.payment.id },
      });
    }
  }

  await tx.supplierPayment.create({
    data: {
      id: payload.payment.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      supplierId: supplier.id,
      method: payload.payment.method,
      amount: BigInt(payload.payment.amount),
      reference: payload.payment.reference ?? null,
      cashSessionId: payload.payment.cashSessionId ?? null,
      note: payload.payment.note ?? null,
    },
  });
  changes.push({
    entityType: 'supplier_payment',
    entityId: payload.payment.id,
    branchId,
    action: 'UPSERT',
  });

  const delta = -BigInt(payload.payment.amount);
  await tx.supplierTransaction.create({
    data: {
      id: payload.ledgerId,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      supplierId: supplier.id,
      type: 'PAYMENT',
      amount: delta,
      refType: 'SUPPLIER_PAYMENT',
      refId: payload.payment.id,
    },
  });
  changes.push({
    entityType: 'supplier_transaction',
    entityId: payload.ledgerId,
    branchId,
    action: 'UPSERT',
  });

  const updatedSupplier = await tx.supplier.update({
    where: { id: supplier.id },
    data: { balance: { increment: delta }, deletedAt: null, lastSeq: seq, updatedAt: occurredAt },
  });
  changes.push({ entityType: 'supplier', entityId: supplier.id, action: 'UPSERT' });

  if (
    payload.cashMovementId &&
    payload.payment.cashSessionId &&
    payload.payment.method === 'CASH'
  ) {
    await tx.cashMovement.create({
      data: {
        id: payload.cashMovementId,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate,
        opId,
        cashSessionId: payload.payment.cashSessionId,
        type: 'SUPPLIER_PAYMENT',
        amount: -BigInt(payload.payment.amount),
        refType: 'SUPPLIER_PAYMENT',
        refId: payload.payment.id,
        note: payload.payment.note ?? null,
      },
    });
    changes.push({
      entityType: 'cash_movement',
      entityId: payload.cashMovementId,
      branchId,
      action: 'UPSERT',
    });
  }

  return applied(changes, conflicts, {
    id: payload.payment.id,
    supplierId: supplier.id,
    balance: Number(updatedSupplier.balance),
  });
}

export async function handleSupplierAdjustBalance(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'supplier.adjustBalance'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, seq, actorMemberId } = ctx;
  const conflicts: PendingConflict[] = [];
  const allowed = await hasPermissionWithApprover(
    tx,
    organizationId,
    branchId,
    access,
    ['ledger.adjust'],
    payload.approvedByMemberId,
  );
  if (!allowed) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'supplier_transaction',
      entityId: payload.entry.id,
      branchId,
      details: { permission: 'ledger.adjust', actorMemberId },
    });
  }
  const supplier = await tx.supplier.findFirst({
    where: { id: payload.entry.supplierId, organizationId },
  });
  if (!supplier) return blocked(`Supplier ${payload.entry.supplierId} not found`);

  const amount = BigInt(payload.entry.amount);
  const occurred = new Date(payload.entry.occurredAt);
  await tx.supplierTransaction.create({
    data: {
      id: payload.entry.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt: occurred,
      businessDate: parseBusinessDate(payload.entry.businessDate),
      opId,
      supplierId: supplier.id,
      type: payload.entry.type,
      amount,
      reason: payload.entry.reason,
      approvedBy: payload.approvedByMemberId ?? null,
    },
  });
  const updatedSupplier = await tx.supplier.update({
    where: { id: supplier.id },
    data: { balance: { increment: amount }, lastSeq: seq, updatedAt: occurred },
  });
  return applied(
    [
      {
        entityType: 'supplier_transaction',
        entityId: payload.entry.id,
        branchId,
        action: 'UPSERT',
      },
      { entityType: 'supplier', entityId: supplier.id, action: 'UPSERT' },
    ],
    conflicts,
    { id: payload.entry.id, supplierId: supplier.id, balance: Number(updatedSupplier.balance) },
  );
}
