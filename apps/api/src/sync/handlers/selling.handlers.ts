import type { Prisma } from '@prisma/client';
import type { OperationPayload } from '@pos/validation';
import {
  calculateSale,
  discountApprovalOutcome,
  isWithinCreditLimit,
  toBaseQtyMilli,
} from '@pos/domain';
import { uuidv7 } from '../../common/ids.js';
import type { ChangeEntry } from '../../change/change-recorder.service.js';
import {
  hasPermissionWithApprover,
  loadMemberBranchAccess,
  memberHasPermission,
  type MemberBranchAccess,
} from '../sync-permissions.js';
import {
  applied,
  blocked,
  decimalToMilli,
  e4ToDecimal,
  milliToDecimal,
  parseBusinessDate,
  type HandlerOutcome,
  type PendingConflict,
  type SyncOpContext,
} from '../sync.types.js';

export async function applyInventoryMovement(
  ctx: SyncOpContext,
  input: {
    id: string;
    variantId: string;
    deltaBaseMilli: number;
    type: string;
    unitCostE4?: number | null;
    refType: string;
    refId: string;
    reason?: string | null;
  },
  changes: ChangeEntry[],
  conflicts: PendingConflict[],
): Promise<{ newQtyMilli: number; inventoryId: string }> {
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

  // Check for STOCKTAKE_OVERLAP (C2): a later-arriving movement whose occurredAt is earlier than a prior STOCKTAKE adjustment.
  if (input.type !== 'STOCKTAKE') {
    const laterStocktake = await tx.inventoryMovement.findFirst({
      where: {
        organizationId,
        branchId,
        variantId: input.variantId,
        type: 'STOCKTAKE',
        occurredAt: { gt: occurredAt },
      },
      select: { id: true, occurredAt: true, refId: true },
    });
    if (laterStocktake) {
      conflicts.push({
        type: 'STOCKTAKE_OVERLAP',
        severity: 'CRITICAL',
        entityType: 'inventory',
        entityId: input.variantId,
        branchId,
        details: {
          movementId: input.id,
          movementOccurredAt: occurredAt.toISOString(),
          stocktakeMovementId: laterStocktake.id,
          stocktakeOccurredAt: laterStocktake.occurredAt.toISOString(),
        },
      });
    }
  }

  await tx.inventoryMovement.create({
    data: {
      id: input.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      variantId: input.variantId,
      quantity: milliToDecimal(input.deltaBaseMilli),
      type: input.type,
      unitCost:
        input.unitCostE4 !== undefined && input.unitCostE4 !== null
          ? e4ToDecimal(input.unitCostE4)
          : null,
      refType: input.refType,
      refId: input.refId,
      reason: input.reason ?? null,
    },
  });
  changes.push({
    entityType: 'inventory_movement',
    entityId: input.id,
    branchId,
    action: 'UPSERT',
  });

  const existingInv = await tx.inventory.findUnique({
    where: {
      organizationId_branchId_variantId: {
        organizationId,
        branchId,
        variantId: input.variantId,
      },
    },
  });

  let newQtyMilli: number;
  let inventoryId: string;
  if (existingInv) {
    newQtyMilli = decimalToMilli(existingInv.quantity) + input.deltaBaseMilli;
    inventoryId = existingInv.id;
    await tx.inventory.update({
      where: { id: existingInv.id },
      data: {
        quantity: milliToDecimal(newQtyMilli),
        lastSeq: seq,
        updatedAt: occurredAt,
      },
    });
  } else {
    inventoryId = uuidv7();
    newQtyMilli = input.deltaBaseMilli;
    await tx.inventory.create({
      data: {
        id: inventoryId,
        organizationId,
        branchId,
        variantId: input.variantId,
        quantity: milliToDecimal(newQtyMilli),
        averageCost:
          input.unitCostE4 !== undefined && input.unitCostE4 !== null
            ? e4ToDecimal(input.unitCostE4)
            : null,
        lastSeq: seq,
        updatedAt: occurredAt,
      },
    });
  }
  changes.push({ entityType: 'inventory', entityId: inventoryId, branchId, action: 'UPSERT' });

  if (newQtyMilli < 0 && input.deltaBaseMilli < 0) {
    conflicts.push({
      type: 'NEGATIVE_STOCK',
      severity: 'WARNING',
      entityType: 'inventory',
      entityId: inventoryId,
      branchId,
      details: {
        variantId: input.variantId,
        quantityMilli: newQtyMilli,
        deltaMilli: input.deltaBaseMilli,
        refType: input.refType,
        refId: input.refId,
      },
    });
  }

  return { newQtyMilli, inventoryId };
}

export async function handleSaleComplete(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'sale.complete'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];
  const sale = payload.sale;
  const saleBusinessDate = parseBusinessDate(sale.businessDate);

  // Verify referenced rows exist; if missing, BLOCKED (will retry after dependency arrives).
  if (sale.customerId) {
    const cust = await tx.customer.findFirst({
      where: { id: sale.customerId, organizationId },
    });
    if (!cust) return blocked(`Customer ${sale.customerId} not found`);
  }
  let cashSessionStatus: string | null = null;
  if (sale.cashSessionId) {
    const cs = await tx.cashSession.findFirst({
      where: { id: sale.cashSessionId, organizationId },
      select: { id: true, status: true },
    });
    if (!cs) return blocked(`Cash session ${sale.cashSessionId} not found`);
    cashSessionStatus = cs.status;
  }

  const variantsById = new Map<string, { id: string; productId: string; trackStock: boolean }>();
  for (const item of payload.items) {
    if (!variantsById.has(item.variantId)) {
      const variant = await tx.productVariant.findFirst({
        where: { id: item.variantId, organizationId },
        include: { product: { select: { trackStock: true } } },
      });
      if (!variant) return blocked(`Variant ${item.variantId} not found`);
      variantsById.set(variant.id, {
        id: variant.id,
        productId: variant.productId,
        trackStock: variant.product.trackStock,
      });
    }
    const pu = await tx.productUnit.findFirst({
      where: { id: item.productUnitId, organizationId },
      select: { id: true },
    });
    if (!pu) return blocked(`ProductUnit ${item.productUnitId} not found`);
  }

  // Permission checks (Facts are ALWAYS accepted and flagged, never rejected — Invariant 4).
  if (!memberHasPermission(access, 'sale.create')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'sale',
      entityId: sale.id,
      branchId,
      details: { permission: 'sale.create', actorMemberId },
    });
  }

  // Discount permission & limit check (Scenario AT, SECURITY §3.3).
  const hasDiscount = sale.lineDiscountTotal > 0 || sale.orderDiscountTotal > 0;
  if (hasDiscount) {
    const approverIds = new Set<string>();
    for (const d of payload.discounts) {
      if (d.approvedBy) approverIds.add(d.approvedBy);
    }
    const approverLimits: number[] = [];
    for (const approverId of approverIds) {
      const appAccess = await loadMemberBranchAccess(tx, organizationId, approverId, branchId);
      if (memberHasPermission(appAccess, 'sale.discount')) {
        approverLimits.push(appAccess.discountLimitBp);
      }
    }
    const actorCanDiscount = memberHasPermission(access, 'sale.discount');
    if (!actorCanDiscount && approverLimits.length === 0) {
      conflicts.push({
        type: 'ACTOR_NOT_PERMITTED',
        severity: 'CRITICAL',
        entityType: 'sale',
        entityId: sale.id,
        branchId,
        details: { permission: 'sale.discount', actorMemberId },
      });
    } else {
      const outcome = discountApprovalOutcome(
        actorCanDiscount ? access.discountLimitBp : 0,
        approverLimits,
        {
          lineGross: payload.items.map((i) => i.grossAmount),
          lineDiscounts: payload.items.map((i) => i.discountAmount),
          orderDiscountTotal: sale.orderDiscountTotal,
        },
      );
      if (!outcome.allowed) {
        conflicts.push({
          type: 'DISCOUNT_LIMIT_EXCEEDED',
          severity: 'WARNING',
          entityType: 'sale',
          entityId: sale.id,
          branchId,
          details: {
            actorLimitBp: access.discountLimitBp,
            approverLimitsBp: approverLimits,
            lineDiscountTotal: sale.lineDiscountTotal,
            orderDiscountTotal: sale.orderDiscountTotal,
            subtotal: sale.subtotal,
          },
        });
      }
    }
  }

  // Recalculate totals using @pos/domain to check C10 (TOTAL_MISMATCH).
  try {
    const lineDiscByItem = new Map<string, { kind: 'AMOUNT' | 'PERCENT'; value: number }>();
    let orderDisc: { kind: 'AMOUNT' | 'PERCENT'; value: number } | null = null;
    for (const d of payload.discounts) {
      if (d.saleItemId) {
        lineDiscByItem.set(d.saleItemId, { kind: d.kind, value: d.value });
      } else {
        orderDisc = { kind: d.kind, value: d.value };
      }
    }
    const recalc = calculateSale(
      payload.items.map((item) => ({
        unitPrice: item.unitPrice,
        qtyMilli: item.qtyMilli,
        lineDiscount:
          lineDiscByItem.get(item.id) ??
          (item.discountAmount > 0 ? { kind: 'AMOUNT', value: item.discountAmount } : null),
        taxRateBp: item.taxRateBp,
        taxInclusive: item.taxInclusive,
      })),
      orderDisc ??
        (sale.orderDiscountTotal > 0 ? { kind: 'AMOUNT', value: sale.orderDiscountTotal } : null),
    );
    const expectedTotal = recalc.totalBeforeRounding + sale.roundingAmount;
    if (
      recalc.subtotal !== sale.subtotal ||
      recalc.taxTotal !== sale.taxTotal ||
      expectedTotal !== sale.total ||
      sale.paidTotal + sale.creditAmount !== sale.total
    ) {
      conflicts.push({
        type: 'TOTAL_MISMATCH',
        severity: 'CRITICAL',
        entityType: 'sale',
        entityId: sale.id,
        branchId,
        details: {
          sentTotal: sale.total,
          recalculatedTotal: expectedTotal,
          sentSubtotal: sale.subtotal,
          recalculatedSubtotal: recalc.subtotal,
          sentTaxTotal: sale.taxTotal,
          recalculatedTaxTotal: recalc.taxTotal,
        },
      });
    }
  } catch (err) {
    conflicts.push({
      type: 'TOTAL_MISMATCH',
      severity: 'CRITICAL',
      entityType: 'sale',
      entityId: sale.id,
      branchId,
      details: { error: err instanceof Error ? err.message : 'Recalculation failed' },
    });
  }

  // Persist sale, items, discounts, payments.
  await tx.sale.create({
    data: {
      id: sale.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate: saleBusinessDate,
      opId,
      receiptNumber: sale.receiptNumber,
      customerId: sale.customerId ?? null,
      cashSessionId: sale.cashSessionId ?? null,
      priceType: sale.priceType,
      currencyCode: sale.currencyCode,
      currencyExponent: sale.currencyExponent,
      creditApprovedBy: sale.creditApprovedBy ?? null,
      subtotal: BigInt(sale.subtotal),
      lineDiscountTotal: BigInt(sale.lineDiscountTotal),
      orderDiscountTotal: BigInt(sale.orderDiscountTotal),
      taxTotal: BigInt(sale.taxTotal),
      taxAdded: BigInt(sale.taxAdded),
      roundingAmount: BigInt(sale.roundingAmount),
      total: BigInt(sale.total),
      paidTotal: BigInt(sale.paidTotal),
      creditAmount: BigInt(sale.creditAmount),
      receiptSnapshot: sale.receiptSnapshot as unknown as Prisma.InputJsonValue,
      note: sale.note ?? null,
      returnStatus: 'NONE',
      lastSeq: seq,
    },
  });
  changes.push({ entityType: 'sale', entityId: sale.id, branchId, action: 'UPSERT' });

  for (const item of payload.items) {
    await tx.saleItem.create({
      data: {
        id: item.id,
        organizationId,
        saleId: sale.id,
        lineNo: item.lineNo,
        variantId: item.variantId,
        productUnitId: item.productUnitId,
        productName: item.productName,
        variantName: item.variantName,
        sku: item.sku ?? null,
        barcode: item.barcode ?? null,
        unitName: item.unitName,
        unitFactor: milliToDecimal(item.unitFactorMilli),
        quantity: milliToDecimal(item.qtyMilli),
        unitPrice: BigInt(item.unitPrice),
        unitCost:
          item.unitCostE4 !== undefined && item.unitCostE4 !== null
            ? e4ToDecimal(item.unitCostE4)
            : null,
        grossAmount: BigInt(item.grossAmount),
        discountAmount: BigInt(item.discountAmount),
        orderDiscountShare: BigInt(item.orderDiscountShare),
        taxRateBp: item.taxRateBp,
        taxInclusive: item.taxInclusive,
        taxAmount: BigInt(item.taxAmount),
        netTotal: BigInt(item.netTotal),
      },
    });
    changes.push({ entityType: 'sale_item', entityId: item.id, branchId, action: 'UPSERT' });
  }

  for (const disc of payload.discounts) {
    await tx.saleDiscount.create({
      data: {
        id: disc.id,
        organizationId,
        saleId: sale.id,
        saleItemId: disc.saleItemId ?? null,
        kind: disc.kind,
        value: BigInt(disc.value),
        amount: BigInt(disc.amount),
        limitBp: disc.limitBp,
        reason: disc.reason ?? null,
        approvedBy: disc.approvedBy ?? null,
      },
    });
  }

  let cashReceived = 0;
  for (const pay of payload.payments) {
    if (pay.method === 'CASH') cashReceived += pay.amount;
    await tx.salePayment.create({
      data: {
        id: pay.id,
        organizationId,
        saleId: sale.id,
        method: pay.method,
        amount: BigInt(pay.amount),
        tendered: pay.tendered !== undefined && pay.tendered !== null ? BigInt(pay.tendered) : null,
        changeGiven:
          pay.changeGiven !== undefined && pay.changeGiven !== null
            ? BigInt(pay.changeGiven)
            : null,
        verificationStatus: pay.verificationStatus,
        reference: pay.reference ?? null,
      },
    });
    changes.push({ entityType: 'sale_payment', entityId: pay.id, branchId, action: 'UPSERT' });
  }

  // Inventory movements for tracked variants.
  const movByItem = new Map(payload.movementIds.map((m) => [m.saleItemId, m.movementId]));
  const saleCtx: SyncOpContext = { ...ctx, businessDate: saleBusinessDate };
  for (const item of payload.items) {
    const info = variantsById.get(item.variantId);
    if (!info?.trackStock) continue;
    const movId = movByItem.get(item.id) ?? uuidv7();
    const baseQty = toBaseQtyMilli(item.qtyMilli, item.unitFactorMilli);
    await applyInventoryMovement(
      saleCtx,
      {
        id: movId,
        variantId: item.variantId,
        deltaBaseMilli: -baseQty,
        type: 'SALE',
        unitCostE4: item.unitCostE4 ?? null,
        refType: 'SALE',
        refId: sale.id,
      },
      changes,
      conflicts,
    );
  }

  // Customer credit ledger + credit permission / limit checks (C6, Scenario AU).
  if (sale.creditAmount > 0 && sale.customerId) {
    const customer = await tx.customer.findFirstOrThrow({
      where: { id: sale.customerId, organizationId },
    });
    const currentBalance = Number(customer.balance);
    const creditLimit = customer.creditLimit !== null ? Number(customer.creditLimit) : null;
    const withinLimit = isWithinCreditLimit(
      Math.max(0, currentBalance),
      creditLimit,
      sale.creditAmount,
    );

    const creditAllowed = await hasPermissionWithApprover(
      tx,
      organizationId,
      branchId,
      access,
      withinLimit ? ['customer.credit'] : ['customer.credit', 'customer.credit.manage'],
      sale.creditApprovedBy,
    );
    if (!creditAllowed) {
      conflicts.push({
        type: 'ACTOR_NOT_PERMITTED',
        severity: 'CRITICAL',
        entityType: 'sale',
        entityId: sale.id,
        branchId,
        details: {
          permission: withinLimit ? 'customer.credit' : 'customer.credit.manage',
          actorMemberId,
          creditAmount: sale.creditAmount,
        },
      });
    }
    if (!withinLimit) {
      conflicts.push({
        type: 'CREDIT_LIMIT_EXCEEDED',
        severity: 'WARNING',
        entityType: 'customer',
        entityId: customer.id,
        branchId,
        details: {
          saleId: sale.id,
          previousBalance: currentBalance,
          creditAmount: sale.creditAmount,
          newBalance: currentBalance + sale.creditAmount,
          creditLimit,
        },
      });
    }

    const txId = payload.customerTransactionId ?? uuidv7();
    await tx.customerTransaction.create({
      data: {
        id: txId,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate: saleBusinessDate,
        opId,
        customerId: customer.id,
        type: 'SALE_CREDIT',
        amount: BigInt(sale.creditAmount),
        refType: 'SALE',
        refId: sale.id,
        approvedBy: sale.creditApprovedBy ?? null,
      },
    });
    changes.push({
      entityType: 'customer_transaction',
      entityId: txId,
      branchId,
      action: 'UPSERT',
    });

    // Fact beats delete: if customer was soft-deleted, restore and flag (CONFLICT_RESOLUTION §5).
    if (customer.deletedAt !== null) {
      conflicts.push({
        type: 'FIELD_CLASH',
        severity: 'WARNING',
        entityType: 'customer',
        entityId: customer.id,
        branchId,
        details: { reason: 'RESTORED_BY_CREDIT_SALE', saleId: sale.id },
      });
    }
    await tx.customer.update({
      where: { id: customer.id },
      data: {
        balance: { increment: BigInt(sale.creditAmount) },
        deletedAt: null,
        lastSeq: seq,
        updatedAt: occurredAt,
      },
    });
    changes.push({ entityType: 'customer', entityId: customer.id, action: 'UPSERT' });
  }

  // Cash movement for cash payments.
  if (sale.cashSessionId && cashReceived > 0) {
    if (cashSessionStatus === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: sale.cashSessionId,
        branchId,
        details: { refType: 'SALE', refId: sale.id, amount: cashReceived },
      });
    }
    const cmId = payload.cashMovementId ?? uuidv7();
    await tx.cashMovement.create({
      data: {
        id: cmId,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate: saleBusinessDate,
        opId,
        cashSessionId: sale.cashSessionId,
        type: 'SALE',
        amount: BigInt(cashReceived),
        refType: 'SALE',
        refId: sale.id,
      },
    });
    changes.push({ entityType: 'cash_movement', entityId: cmId, branchId, action: 'UPSERT' });
  }

  return applied(changes, conflicts, {
    id: sale.id,
    receiptNumber: sale.receiptNumber,
    total: sale.total,
    lastSeq: Number(seq),
  });
}

export async function handleSaleReturn(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'sale.return'>,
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
  const ret = payload.return;

  const originalSale = await tx.sale.findFirst({
    where: { id: ret.originalSaleId, organizationId },
    include: { items: true },
  });
  if (!originalSale) return blocked(`Original sale ${ret.originalSaleId} not found`);

  const approverId = payload.approvedByMemberId ?? ret.approvedBy ?? null;
  const permitted = await hasPermissionWithApprover(
    tx,
    organizationId,
    branchId,
    access,
    ['sale.return', 'sale.refund'],
    approverId,
  );
  if (!permitted) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'sale_return',
      entityId: ret.id,
      branchId,
      details: { permissions: ['sale.return', 'sale.refund'], actorMemberId },
    });
  }

  if (ret.cashSessionId) {
    const cs = await tx.cashSession.findFirst({
      where: { id: ret.cashSessionId, organizationId },
      select: { id: true, status: true },
    });
    if (!cs) return blocked(`Cash session ${ret.cashSessionId} not found`);
    if (cs.status === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: cs.id,
        branchId,
        details: { refType: 'SALE_RETURN', refId: ret.id },
      });
    }
  }

  const saleItemsById = new Map(originalSale.items.map((i) => [i.id, i]));
  for (const item of payload.items) {
    if (!saleItemsById.has(item.saleItemId)) {
      return blocked(`Sale item ${item.saleItemId} not found`);
    }
  }

  await tx.saleReturn.create({
    data: {
      id: ret.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      originalSaleId: originalSale.id,
      returnNumber: ret.returnNumber,
      reasonCode: ret.reasonCode,
      note: ret.note ?? null,
      total: BigInt(ret.total),
      creditReduction: BigInt(ret.creditReduction),
      refundTotal: BigInt(ret.refundTotal),
      cashSessionId: ret.cashSessionId ?? null,
      approvedBy: approverId,
    },
  });
  changes.push({ entityType: 'sale_return', entityId: ret.id, branchId, action: 'UPSERT' });

  for (const item of payload.items) {
    const origItem = saleItemsById.get(item.saleItemId)!;
    // Check prior returned qty for OVER_RETURN (C5).
    const priorReturned = await tx.saleReturnItem.findMany({
      where: { organizationId, saleItemId: item.saleItemId },
      select: { quantity: true },
    });
    const priorMilli = priorReturned.reduce((sum, r) => sum + decimalToMilli(r.quantity), 0);
    const soldMilli = decimalToMilli(origItem.quantity);
    if (priorMilli + item.qtyMilli > soldMilli) {
      conflicts.push({
        type: 'OVER_RETURN',
        severity: 'CRITICAL',
        entityType: 'sale_return',
        entityId: ret.id,
        branchId,
        details: {
          saleItemId: item.saleItemId,
          soldQtyMilli: soldMilli,
          priorReturnedQtyMilli: priorMilli,
          returningQtyMilli: item.qtyMilli,
        },
      });
    }

    await tx.saleReturnItem.create({
      data: {
        id: item.id,
        organizationId,
        saleReturnId: ret.id,
        saleItemId: item.saleItemId,
        quantity: milliToDecimal(item.qtyMilli),
        amount: BigInt(item.amount),
        taxAmount: BigInt(item.taxAmount),
        restock: item.restock,
      },
    });
    changes.push({ entityType: 'sale_return_item', entityId: item.id, branchId, action: 'UPSERT' });

    if (item.restock) {
      const baseQty = toBaseQtyMilli(item.qtyMilli, decimalToMilli(origItem.unitFactor));
      await applyInventoryMovement(
        ctx,
        {
          id: item.movementId ?? uuidv7(),
          variantId: origItem.variantId,
          deltaBaseMilli: baseQty,
          type: 'SALE_RETURN',
          refType: 'SALE_RETURN',
          refId: ret.id,
        },
        changes,
        conflicts,
      );
    }
  }

  for (const ref of payload.refunds) {
    const sessId = ref.cashSessionId ?? ret.cashSessionId ?? null;
    await tx.refund.create({
      data: {
        id: ref.id,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate,
        opId,
        saleReturnId: ret.id,
        method: ref.method,
        amount: BigInt(ref.amount),
        verificationStatus: ref.verificationStatus,
        reference: ref.reference ?? null,
        cashSessionId: sessId,
      },
    });
    changes.push({ entityType: 'refund', entityId: ref.id, branchId, action: 'UPSERT' });

    if (ref.method === 'CASH' && sessId && ref.amount > 0) {
      const cmId = ref.cashMovementId ?? uuidv7();
      await tx.cashMovement.create({
        data: {
          id: cmId,
          organizationId,
          branchId,
          deviceId,
          createdBy: actorMemberId,
          occurredAt,
          businessDate,
          opId,
          cashSessionId: sessId,
          type: 'REFUND',
          amount: -BigInt(ref.amount),
          refType: 'REFUND',
          refId: ref.id,
        },
      });
      changes.push({ entityType: 'cash_movement', entityId: cmId, branchId, action: 'UPSERT' });
    }
  }

  if (ret.creditReduction > 0 && originalSale.customerId) {
    const txId = payload.customerTransactionId ?? uuidv7();
    const delta = -BigInt(ret.creditReduction);
    await tx.customerTransaction.create({
      data: {
        id: txId,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate,
        opId,
        customerId: originalSale.customerId,
        type: 'RETURN_CREDIT',
        amount: delta,
        refType: 'SALE_RETURN',
        refId: ret.id,
        approvedBy: approverId,
      },
    });
    await tx.customer.update({
      where: { id: originalSale.customerId },
      data: { balance: { increment: delta }, lastSeq: seq, updatedAt: occurredAt },
    });
    changes.push({
      entityType: 'customer_transaction',
      entityId: txId,
      branchId,
      action: 'UPSERT',
    });
    changes.push({ entityType: 'customer', entityId: originalSale.customerId, action: 'UPSERT' });
  }

  // Update original sale returnStatus projection.
  const allReturnItems = await tx.saleReturnItem.findMany({
    where: { organizationId, saleItemId: { in: originalSale.items.map((i) => i.id) } },
    select: { saleItemId: true, quantity: true },
  });
  const returnedByLine = new Map<string, number>();
  for (const ri of allReturnItems) {
    returnedByLine.set(
      ri.saleItemId,
      (returnedByLine.get(ri.saleItemId) ?? 0) + decimalToMilli(ri.quantity),
    );
  }
  const allFull = originalSale.items.every(
    (item) => (returnedByLine.get(item.id) ?? 0) >= decimalToMilli(item.quantity),
  );
  await tx.sale.update({
    where: { id: originalSale.id },
    data: { returnStatus: allFull ? 'FULL' : 'PARTIAL', lastSeq: seq },
  });
  changes.push({ entityType: 'sale', entityId: originalSale.id, branchId, action: 'UPSERT' });

  return applied(changes, conflicts, {
    id: ret.id,
    originalSaleId: originalSale.id,
    returnStatus: allFull ? 'FULL' : 'PARTIAL',
  });
}

export async function handleCashSessionOpen(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'cashSession.open'>,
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
  if (!memberHasPermission(access, 'cash.session')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'cash_session',
      entityId: payload.session.id,
      branchId,
      details: { permission: 'cash.session', actorMemberId },
    });
  }
  await tx.cashSession.create({
    data: {
      id: payload.session.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      status: 'OPEN',
      openingFloat: BigInt(payload.session.openingFloat),
      lastSeq: seq,
    },
  });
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
      cashSessionId: payload.session.id,
      type: 'OPENING',
      amount: BigInt(payload.session.openingFloat),
      refType: 'CASH_MOVEMENT',
      refId: payload.session.id,
    },
  });
  return applied(
    [
      { entityType: 'cash_session', entityId: payload.session.id, branchId, action: 'UPSERT' },
      { entityType: 'cash_movement', entityId: payload.cashMovementId, branchId, action: 'UPSERT' },
    ],
    conflicts,
    { id: payload.session.id, status: 'OPEN', openingFloat: payload.session.openingFloat },
  );
}

export async function handleCashSessionClose(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'cashSession.close'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  if (!memberHasPermission(access, 'cash.session')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'cash_session',
      entityId: payload.sessionId,
      branchId,
      details: { permission: 'cash.session', actorMemberId },
    });
  }
  const session = await tx.cashSession.findFirst({
    where: { id: payload.sessionId, organizationId },
  });
  if (!session) return blocked(`Cash session ${payload.sessionId} not found`);

  await tx.cashSession.update({
    where: { id: session.id },
    data: {
      status: 'CLOSED',
      closedAt: occurredAt,
      closedBy: actorMemberId,
      expectedAmount: BigInt(payload.expectedAmount),
      countedAmount: BigInt(payload.countedAmount),
      difference: BigInt(payload.difference),
      note: payload.note ?? null,
      lastSeq: seq,
    },
  });
  return applied(
    [{ entityType: 'cash_session', entityId: session.id, branchId, action: 'UPSERT' }],
    conflicts,
    { id: session.id, status: 'CLOSED', difference: payload.difference },
  );
}

export async function handleCashMovementRecord(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'cashMovement.record'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, actorMemberId, occurredAt, businessDate } =
    ctx;
  const conflicts: PendingConflict[] = [];
  if (!memberHasPermission(access, 'cash.movement')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'cash_movement',
      entityId: payload.movement.id,
      branchId,
      details: { permission: 'cash.movement', actorMemberId },
    });
  }
  const session = await tx.cashSession.findFirst({
    where: { id: payload.movement.cashSessionId, organizationId },
  });
  if (!session) return blocked(`Cash session ${payload.movement.cashSessionId} not found`);
  if (session.status === 'CLOSED') {
    conflicts.push({
      type: 'LATE_CASH_MOVEMENT',
      severity: 'WARNING',
      entityType: 'cash_session',
      entityId: session.id,
      branchId,
      details: {
        movementId: payload.movement.id,
        type: payload.movement.type,
        amount: payload.movement.amount,
      },
    });
  }
  const signedAmount =
    payload.movement.type === 'CASH_OUT'
      ? -BigInt(payload.movement.amount)
      : BigInt(payload.movement.amount);
  await tx.cashMovement.create({
    data: {
      id: payload.movement.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      cashSessionId: session.id,
      type: payload.movement.type,
      amount: signedAmount,
      refType: 'CASH_MOVEMENT',
      refId: payload.movement.id,
      note: payload.movement.note,
    },
  });
  return applied(
    [{ entityType: 'cash_movement', entityId: payload.movement.id, branchId, action: 'UPSERT' }],
    conflicts,
    { id: payload.movement.id, amount: Number(signedAmount) },
  );
}

export async function handleExpenseRecord(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'expense.record'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, actorMemberId, occurredAt, businessDate } =
    ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];
  if (!memberHasPermission(access, 'expense.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'expense',
      entityId: payload.expense.id,
      branchId,
      details: { permission: 'expense.manage', actorMemberId },
    });
  }
  const cat = await tx.expenseCategory.findFirst({
    where: { id: payload.expense.categoryId, organizationId },
    select: { id: true },
  });
  if (!cat) return blocked(`Expense category ${payload.expense.categoryId} not found`);

  if (payload.expense.cashSessionId) {
    const cs = await tx.cashSession.findFirst({
      where: { id: payload.expense.cashSessionId, organizationId },
      select: { id: true, status: true },
    });
    if (!cs) return blocked(`Cash session ${payload.expense.cashSessionId} not found`);
    if (cs.status === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: cs.id,
        branchId,
        details: { refType: 'EXPENSE', refId: payload.expense.id },
      });
    }
  }

  await tx.expense.create({
    data: {
      id: payload.expense.id,
      organizationId,
      branchId,
      deviceId,
      createdBy: actorMemberId,
      occurredAt,
      businessDate,
      opId,
      categoryId: payload.expense.categoryId,
      amount: BigInt(payload.expense.amount),
      method: payload.expense.method,
      note: payload.expense.note ?? null,
      cashSessionId: payload.expense.cashSessionId ?? null,
    },
  });
  changes.push({ entityType: 'expense', entityId: payload.expense.id, branchId, action: 'UPSERT' });

  if (
    payload.cashMovementId &&
    payload.expense.cashSessionId &&
    payload.expense.method === 'CASH'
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
        cashSessionId: payload.expense.cashSessionId,
        type: 'EXPENSE',
        amount: -BigInt(payload.expense.amount),
        refType: 'EXPENSE',
        refId: payload.expense.id,
        note: payload.expense.note ?? null,
      },
    });
    changes.push({
      entityType: 'cash_movement',
      entityId: payload.cashMovementId,
      branchId,
      action: 'UPSERT',
    });
  }
  return applied(changes, conflicts, { id: payload.expense.id, amount: payload.expense.amount });
}

export async function handleExpenseVoid(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'expense.void'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, deviceId, opId, actorMemberId, occurredAt, businessDate } =
    ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];
  if (!memberHasPermission(access, 'expense.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'expense',
      entityId: payload.expenseId,
      branchId,
      details: { permission: 'expense.manage', actorMemberId },
    });
  }
  const expense = await tx.expense.findFirst({
    where: { id: payload.expenseId, organizationId },
  });
  if (!expense) return blocked(`Expense ${payload.expenseId} not found`);
  // One-way idempotent void (CONFLICT_RESOLUTION §4).
  if (expense.voidedAt !== null) {
    return applied([], conflicts, { id: expense.id, voidedAt: expense.voidedAt.toISOString() });
  }
  await tx.expense.update({
    where: { id: expense.id },
    data: {
      voidedAt: occurredAt,
      voidedBy: actorMemberId,
      voidReason: payload.reason,
    },
  });
  changes.push({ entityType: 'expense', entityId: expense.id, branchId, action: 'UPSERT' });

  if (payload.reversalCashMovementId && expense.cashSessionId && expense.method === 'CASH') {
    const cs = await tx.cashSession.findFirst({
      where: { id: expense.cashSessionId, organizationId },
      select: { id: true, status: true },
    });
    if (cs?.status === 'CLOSED') {
      conflicts.push({
        type: 'LATE_CASH_MOVEMENT',
        severity: 'WARNING',
        entityType: 'cash_session',
        entityId: cs.id,
        branchId,
        details: { refType: 'EXPENSE', refId: expense.id, reversal: true },
      });
    }
    await tx.cashMovement.create({
      data: {
        id: payload.reversalCashMovementId,
        organizationId,
        branchId,
        deviceId,
        createdBy: actorMemberId,
        occurredAt,
        businessDate,
        opId,
        cashSessionId: expense.cashSessionId,
        type: 'CASH_IN',
        amount: expense.amount,
        refType: 'EXPENSE',
        refId: expense.id,
        note: `Void expense: ${payload.reason}`,
      },
    });
    changes.push({
      entityType: 'cash_movement',
      entityId: payload.reversalCashMovementId,
      branchId,
      action: 'UPSERT',
    });
  }
  return applied(changes, conflicts, { id: expense.id, voidedAt: occurredAt.toISOString() });
}
