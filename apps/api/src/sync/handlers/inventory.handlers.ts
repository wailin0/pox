import type { OperationPayload } from '@pos/validation';
import { toBaseQtyMilli } from '@pos/domain';
import type { ChangeEntry } from '../../change/change-recorder.service.js';
import { mergeFields } from '../field-merge.js';
import { memberHasPermission, type MemberBranchAccess } from '../sync-permissions.js';
import {
  applied,
  blocked,
  decimalToE4,
  decimalToMilli,
  e4ToDecimal,
  milliToDecimal,
  rejected,
  type HandlerOutcome,
  type PendingConflict,
  type SyncOpContext,
} from '../sync.types.js';
import { applyInventoryMovement } from './selling.handlers.js';

export async function handleInventoryAdjust(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'inventory.adjust'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, actorMemberId, occurredAt, businessDate } =
    ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];

  if (!memberHasPermission(access, 'inventory.adjust')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'stock_adjustment',
      entityId: payload.adjustment.id,
      branchId,
      details: { permission: 'inventory.adjust', actorMemberId },
    });
  }
  for (const item of payload.items) {
    const v = await tx.productVariant.findFirst({
      where: { id: item.variantId, organizationId },
      select: { id: true },
    });
    if (!v) return blocked(`Variant ${item.variantId} not found`);
  }

  await tx.stockAdjustment.create({
    data: {
      id: payload.adjustment.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      reasonCode: payload.adjustment.reasonCode,
      note: payload.adjustment.note ?? null,
    },
  });
  changes.push({
    entityType: 'stock_adjustment',
    entityId: payload.adjustment.id,
    branchId,
    action: 'UPSERT',
  });

  const movType =
    payload.adjustment.reasonCode === 'CORRECTION' ? 'ADJUSTMENT' : payload.adjustment.reasonCode;

  for (const item of payload.items) {
    await tx.stockAdjustmentItem.create({
      data: {
        id: item.id,
        organizationId,
        stockAdjustmentId: payload.adjustment.id,
        variantId: item.variantId,
        quantityDelta: milliToDecimal(item.quantityDeltaMilli),
        expectedQuantity: milliToDecimal(item.expectedQuantityMilli),
        countedQuantity: milliToDecimal(item.countedQuantityMilli),
      },
    });
    changes.push({
      entityType: 'stock_adjustment_item',
      entityId: item.id,
      branchId,
      action: 'UPSERT',
    });

    await applyInventoryMovement(
      ctx,
      {
        id: item.movementId,
        variantId: item.variantId,
        deltaBaseMilli: item.quantityDeltaMilli,
        type: movType,
        refType: 'STOCK_ADJUSTMENT',
        refId: payload.adjustment.id,
        reason: payload.adjustment.note ?? payload.adjustment.reasonCode,
      },
      changes,
      conflicts,
    );
  }

  return applied(changes, conflicts, {
    id: payload.adjustment.id,
    reasonCode: payload.adjustment.reasonCode,
  });
}

export async function handlePurchaseCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'purchase.create'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];

  if (!memberHasPermission(access, 'purchase.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'purchase',
      entityId: payload.purchase.id,
      branchId,
      details: { permission: 'purchase.manage', actorMemberId },
    });
  }
  const supplier = await tx.supplier.findFirst({
    where: { id: payload.purchase.supplierId, organizationId },
    select: { id: true },
  });
  if (!supplier) return blocked(`Supplier ${payload.purchase.supplierId} not found`);

  for (const item of payload.items) {
    const v = await tx.productVariant.findFirst({
      where: { id: item.variantId, organizationId },
      select: { id: true },
    });
    if (!v) return blocked(`Variant ${item.variantId} not found`);
    const pu = await tx.productUnit.findFirst({
      where: { id: item.productUnitId, organizationId },
      select: { id: true },
    });
    if (!pu) return blocked(`ProductUnit ${item.productUnitId} not found`);
  }

  const existing = await tx.purchase.findFirst({
    where: { id: payload.purchase.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      status: existing.status,
      version: existing.version,
    });
  }

  await tx.purchase.create({
    data: {
      id: payload.purchase.id,
      organizationId,
      branchId,
      supplierId: payload.purchase.supplierId,
      purchaseNumber: payload.purchase.purchaseNumber,
      status: payload.purchase.status,
      orderedAt: payload.purchase.orderedAt ? new Date(payload.purchase.orderedAt) : null,
      total: BigInt(payload.purchase.total),
      note: payload.purchase.note ?? null,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  changes.push({
    entityType: 'purchase',
    entityId: payload.purchase.id,
    branchId,
    action: 'UPSERT',
  });

  for (const item of payload.items) {
    await tx.purchaseItem.create({
      data: {
        id: item.id,
        organizationId,
        purchaseId: payload.purchase.id,
        variantId: item.variantId,
        productUnitId: item.productUnitId,
        unitFactor: milliToDecimal(item.unitFactorMilli),
        orderedQuantity: milliToDecimal(item.orderedQuantityMilli),
        receivedQuantity: milliToDecimal(item.receivedQuantityMilli),
        unitCost: BigInt(item.unitCost),
        lineTotal: BigInt(item.lineTotal),
      },
    });
    changes.push({ entityType: 'purchase_item', entityId: item.id, branchId, action: 'UPSERT' });
  }

  return applied(changes, conflicts, {
    id: payload.purchase.id,
    purchaseNumber: payload.purchase.purchaseNumber,
    status: payload.purchase.status,
    version: 1,
    lastSeq: Number(seq),
  });
}

export async function handlePurchaseUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'purchase.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'purchase.manage')) {
    return rejected('FORBIDDEN', 'Missing purchase.manage permission');
  }
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.purchase.findFirst({
    where: { id: payload.id, organizationId },
    include: { items: true },
  });
  if (!row) return blocked(`Purchase ${payload.id} not found`);

  // CONFLICT_RESOLUTION §4: field merge only while DRAFT or ORDERED.
  if (row.status !== 'DRAFT' && row.status !== 'ORDERED') {
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'purchase',
          entityId: row.id,
          branchId: row.branchId,
          details: {
            reason: 'ALREADY_RECEIVED_OR_CANCELLED',
            status: row.status,
            refused: payload.changes,
          },
        },
      ],
      { id: row.id, status: row.status, version: row.version },
    );
  }

  const currentItems = row.items.map((i) => ({
    id: i.id,
    purchaseId: i.purchaseId,
    variantId: i.variantId,
    productUnitId: i.productUnitId,
    unitFactorMilli: decimalToMilli(i.unitFactor),
    orderedQuantityMilli: decimalToMilli(i.orderedQuantity),
    receivedQuantityMilli: decimalToMilli(i.receivedQuantity),
    unitCost: Number(i.unitCost),
    lineTotal: Number(i.lineTotal),
  }));

  const merged = mergeFields({
    entityType: 'purchase',
    entityId: row.id,
    branchId: row.branchId,
    current: {
      supplierId: row.supplierId,
      purchaseNumber: row.purchaseNumber,
      orderedAt: row.orderedAt ? row.orderedAt.toISOString() : null,
      total: Number(row.total),
      note: row.note,
      items: currentItems,
    },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
  });

  const changes: ChangeEntry[] = [];
  let updated = row;
  if (merged.changed) {
    updated = await tx.purchase.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.supplierId !== undefined
          ? { supplierId: merged.updates.supplierId as string }
          : {}),
        ...(merged.updates.purchaseNumber !== undefined
          ? { purchaseNumber: merged.updates.purchaseNumber as string }
          : {}),
        ...(merged.updates.orderedAt !== undefined
          ? {
              orderedAt:
                merged.updates.orderedAt !== null
                  ? new Date(merged.updates.orderedAt as string)
                  : null,
            }
          : {}),
        ...(merged.updates.total !== undefined
          ? { total: BigInt(merged.updates.total as number) }
          : {}),
        ...(merged.updates.note !== undefined
          ? { note: merged.updates.note as string | null }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
      include: { items: true },
    });
    if (merged.updates.items !== undefined) {
      const nextItems = merged.updates.items as Array<{
        id: string;
        purchaseId: string;
        variantId: string;
        productUnitId: string;
        unitFactorMilli: number;
        orderedQuantityMilli: number;
        receivedQuantityMilli: number;
        unitCost: number;
        lineTotal: number;
      }>;
      await tx.purchaseItem.deleteMany({ where: { organizationId, purchaseId: row.id } });
      for (const item of nextItems) {
        await tx.purchaseItem.create({
          data: {
            id: item.id,
            organizationId,
            purchaseId: row.id,
            variantId: item.variantId,
            productUnitId: item.productUnitId,
            unitFactor: milliToDecimal(item.unitFactorMilli),
            orderedQuantity: milliToDecimal(item.orderedQuantityMilli),
            receivedQuantity: milliToDecimal(item.receivedQuantityMilli),
            unitCost: BigInt(item.unitCost),
            lineTotal: BigInt(item.lineTotal),
          },
        });
      }
    }
    changes.push({ entityType: 'purchase', entityId: row.id, branchId, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    status: updated.status,
    total: Number(updated.total),
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handlePurchaseCancel(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'purchase.cancel'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'purchase.manage')) {
    return rejected('FORBIDDEN', 'Missing purchase.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.purchase.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Purchase ${payload.id} not found`);

  if (row.status === 'CANCELLED') {
    return applied([], [], { id: row.id, status: 'CANCELLED', version: row.version });
  }
  if (row.status === 'PARTIALLY_RECEIVED' || row.status === 'RECEIVED') {
    // CONFLICT_RESOLUTION §4: cancel after receipt is refused and flagged.
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'purchase',
          entityId: row.id,
          branchId: row.branchId,
          details: { reason: 'CANCEL_AFTER_RECEIPT', status: row.status },
        },
      ],
      { id: row.id, status: row.status, version: row.version },
    );
  }
  const updated = await tx.purchase.update({
    where: { id: row.id },
    data: {
      status: 'CANCELLED',
      cancelReason: payload.reason ?? null,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied(
    [{ entityType: 'purchase', entityId: row.id, branchId: row.branchId, action: 'UPSERT' }],
    [],
    { id: updated.id, status: updated.status, version: updated.version },
  );
}

export async function handlePurchaseReceive(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'purchase.receive'>,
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

  if (!memberHasPermission(access, 'purchase.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'purchase_receipt',
      entityId: payload.receipt.id,
      branchId,
      details: { permission: 'purchase.manage', actorMemberId },
    });
  }
  const purchase = await tx.purchase.findFirst({
    where: { id: payload.receipt.purchaseId, organizationId },
    include: { items: true },
  });
  if (!purchase) return blocked(`Purchase ${payload.receipt.purchaseId} not found`);

  const itemsById = new Map(purchase.items.map((i) => [i.id, i]));
  for (const item of payload.items) {
    if (!itemsById.has(item.purchaseItemId)) {
      return blocked(`Purchase item ${item.purchaseItemId} not found`);
    }
  }

  await tx.purchaseReceipt.create({
    data: {
      id: payload.receipt.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      purchaseId: purchase.id,
      note: payload.receipt.note ?? null,
    },
  });
  changes.push({
    entityType: 'purchase_receipt',
    entityId: payload.receipt.id,
    branchId,
    action: 'UPSERT',
  });

  let receiptTotalMinor = 0n;
  for (const item of payload.items) {
    const pItem = itemsById.get(item.purchaseItemId)!;
    const prevReceivedMilli = decimalToMilli(pItem.receivedQuantity);
    const orderedMilli = decimalToMilli(pItem.orderedQuantity);
    const nextReceivedMilli = prevReceivedMilli + item.qtyMilli;

    // C11: OVER_RECEIPT check.
    if (nextReceivedMilli > orderedMilli) {
      conflicts.push({
        type: 'OVER_RECEIPT',
        severity: 'WARNING',
        entityType: 'purchase',
        entityId: purchase.id,
        branchId,
        details: {
          purchaseItemId: pItem.id,
          orderedQtyMilli: orderedMilli,
          previousReceivedQtyMilli: prevReceivedMilli,
          receivingQtyMilli: item.qtyMilli,
        },
      });
    }

    await tx.purchaseReceiptItem.create({
      data: {
        id: item.id,
        organizationId,
        purchaseReceiptId: payload.receipt.id,
        purchaseItemId: pItem.id,
        quantity: milliToDecimal(item.qtyMilli),
        unitCost: BigInt(item.unitCost),
      },
    });
    await tx.purchaseItem.update({
      where: { id: pItem.id },
      data: { receivedQuantity: milliToDecimal(nextReceivedMilli) },
    });

    // Compute line value in minor units: roundHalfUp(unitCost * qtyMilli / 1000)
    const lineValue = (BigInt(item.unitCost) * BigInt(item.qtyMilli) + 500n) / 1000n;
    receiptTotalMinor += lineValue;

    const unitFactorMilli = decimalToMilli(pItem.unitFactor);
    const baseQtyMilli = toBaseQtyMilli(item.qtyMilli, unitFactorMilli);
    // Base unit cost E4: (unitCost * 10000 * 1000) / unitFactorMilli
    const baseUnitCostE4 = Number(
      (BigInt(item.unitCost) * 10_000n * 1000n + BigInt(Math.floor(unitFactorMilli / 2))) /
        BigInt(unitFactorMilli),
    );

    // Moving average cost calculation before updating inventory.
    const existingInv = await tx.inventory.findUnique({
      where: {
        organizationId_branchId_variantId: { organizationId, branchId, variantId: pItem.variantId },
      },
    });
    const prevQtyMilli = existingInv ? decimalToMilli(existingInv.quantity) : 0;
    const prevAvgE4 = existingInv
      ? (decimalToE4(existingInv.averageCost) ?? baseUnitCostE4)
      : baseUnitCostE4;

    const { inventoryId } = await applyInventoryMovement(
      ctx,
      {
        id: item.movementId,
        variantId: pItem.variantId,
        deltaBaseMilli: baseQtyMilli,
        type: 'PURCHASE_RECEIPT',
        unitCostE4: baseUnitCostE4,
        refType: 'PURCHASE_RECEIPT',
        refId: payload.receipt.id,
      },
      changes,
      conflicts,
    );

    // Update moving average cost when stock is positive.
    let nextAvgE4 = baseUnitCostE4;
    if (prevQtyMilli > 0 && prevQtyMilli + baseQtyMilli > 0) {
      const prevVal = BigInt(prevQtyMilli) * BigInt(prevAvgE4);
      const addVal = BigInt(baseQtyMilli) * BigInt(baseUnitCostE4);
      nextAvgE4 = Number((prevVal + addVal) / BigInt(prevQtyMilli + baseQtyMilli));
    }
    await tx.inventory.update({
      where: { id: inventoryId },
      data: { averageCost: e4ToDecimal(nextAvgE4) },
    });
  }

  // Update purchase status.
  const refreshedItems = await tx.purchaseItem.findMany({
    where: { organizationId, purchaseId: purchase.id },
  });
  const allReceived = refreshedItems.every(
    (i) => decimalToMilli(i.receivedQuantity) >= decimalToMilli(i.orderedQuantity),
  );
  const newStatus = allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
  await tx.purchase.update({
    where: { id: purchase.id },
    data: { status: newStatus, version: { increment: 1 }, lastSeq: seq, updatedAt: occurredAt },
  });
  changes.push({ entityType: 'purchase', entityId: purchase.id, branchId, action: 'UPSERT' });

  // Supplier ledger entry (increases what we owe supplier).
  await tx.supplierTransaction.create({
    data: {
      id: payload.supplierLedgerId,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      supplierId: purchase.supplierId,
      type: 'PURCHASE',
      amount: receiptTotalMinor,
      refType: 'PURCHASE_RECEIPT',
      refId: payload.receipt.id,
    },
  });
  await tx.supplier.update({
    where: { id: purchase.supplierId },
    data: { balance: { increment: receiptTotalMinor }, lastSeq: seq, updatedAt: occurredAt },
  });
  changes.push({
    entityType: 'supplier_transaction',
    entityId: payload.supplierLedgerId,
    branchId,
    action: 'UPSERT',
  });
  changes.push({ entityType: 'supplier', entityId: purchase.supplierId, action: 'UPSERT' });

  return applied(changes, conflicts, {
    id: payload.receipt.id,
    purchaseId: purchase.id,
    status: newStatus,
  });
}

export async function handlePurchaseRecordPayment(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'purchase.recordPayment'>,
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
      entityType: 'purchase_payment',
      entityId: payload.payment.id,
      branchId,
      details: { permission: 'supplier.payment.record', actorMemberId },
    });
  }
  const purchase = await tx.purchase.findFirst({
    where: { id: payload.payment.purchaseId, organizationId },
  });
  if (!purchase) return blocked(`Purchase ${payload.payment.purchaseId} not found`);

  if (payload.payment.cashSessionId) {
    const cs = await tx.cashSession.findFirst({
      where: { id: payload.payment.cashSessionId, organizationId },
      select: { id: true, status: true },
    });
    if (!cs) return blocked(`Cash session ${payload.payment.cashSessionId} not found`);
    if (cs.status === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: cs.id,
        branchId,
        details: { refType: 'PURCHASE_PAYMENT', refId: payload.payment.id },
      });
    }
  }

  await tx.purchasePayment.create({
    data: {
      id: payload.payment.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      purchaseId: purchase.id,
      method: payload.payment.method,
      amount: BigInt(payload.payment.amount),
      reference: payload.payment.reference ?? null,
      cashSessionId: payload.payment.cashSessionId ?? null,
    },
  });
  changes.push({
    entityType: 'purchase_payment',
    entityId: payload.payment.id,
    branchId,
    action: 'UPSERT',
  });

  const delta = -BigInt(payload.payment.amount);
  await tx.supplierTransaction.create({
    data: {
      id: payload.supplierLedgerId,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      supplierId: purchase.supplierId,
      type: 'PAYMENT',
      amount: delta,
      refType: 'PURCHASE_PAYMENT',
      refId: payload.payment.id,
    },
  });
  await tx.supplier.update({
    where: { id: purchase.supplierId },
    data: { balance: { increment: delta }, lastSeq: seq, updatedAt: occurredAt },
  });
  changes.push({
    entityType: 'supplier_transaction',
    entityId: payload.supplierLedgerId,
    branchId,
    action: 'UPSERT',
  });
  changes.push({ entityType: 'supplier', entityId: purchase.supplierId, action: 'UPSERT' });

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
        type: 'PURCHASE_PAYMENT',
        amount: -BigInt(payload.payment.amount),
        refType: 'PURCHASE_PAYMENT',
        refId: payload.payment.id,
      },
    });
    changes.push({
      entityType: 'cash_movement',
      entityId: payload.cashMovementId,
      branchId,
      action: 'UPSERT',
    });
  }

  return applied(changes, conflicts, { id: payload.payment.id, purchaseId: purchase.id });
}
