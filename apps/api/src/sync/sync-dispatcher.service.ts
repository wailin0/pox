import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { OperationEnvelope, OperationPayload } from '@pos/validation';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { uuidv7 } from '../common/ids.js';
import { loadMemberBranchAccess } from './sync-permissions.js';
import {
  applied,
  formatBusinessDate,
  parseBusinessDate,
  rejected,
  type ConflictSummary,
  type HandlerOutcome,
  type PendingConflict,
  type SyncOpContext,
} from './sync.types.js';
import {
  handleAuditRecord,
  handleBarcodeAdd,
  handleBarcodeRemove,
  handleCategoryCreate,
  handleCategoryDelete,
  handleCategoryUpdate,
  handleExpenseCategoryCreate,
  handleExpenseCategoryUpdate,
  handlePriceSet,
  handleProductCreate,
  handleProductDelete,
  handleProductUpdate,
  handleSettingsUpdate,
  handleVariantCreate,
  handleVariantDelete,
  handleVariantUpdate,
} from './handlers/catalog.handlers.js';
import {
  handleCustomerAdjustBalance,
  handleCustomerCreate,
  handleCustomerDelete,
  handleCustomerRecordPayment,
  handleCustomerUpdate,
  handleSupplierAdjustBalance,
  handleSupplierCreate,
  handleSupplierDelete,
  handleSupplierRecordPayment,
  handleSupplierUpdate,
} from './handlers/party.handlers.js';
import {
  handleCashMovementRecord,
  handleCashSessionClose,
  handleCashSessionOpen,
  handleExpenseRecord,
  handleExpenseVoid,
  handleSaleComplete,
  handleSaleReturn,
} from './handlers/selling.handlers.js';
import {
  handleInventoryAdjust,
  handlePurchaseCancel,
  handlePurchaseCreate,
  handlePurchaseReceive,
  handlePurchaseRecordPayment,
  handlePurchaseUpdate,
} from './handlers/inventory.handlers.js';

const CLOCK_SKEW_THRESHOLD_MS = 5 * 60 * 1000;

export interface DispatchResult {
  readonly outcome: HandlerOutcome;
  readonly savedConflicts: ConflictSummary[];
}

@Injectable()
export class SyncDispatcherService {
  constructor(
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
  ) {}

  async execute(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      branchId: string;
      deviceId: string;
      envelope: OperationEnvelope;
      seq: bigint;
      receivedAt: Date;
    },
  ): Promise<DispatchResult> {
    const { organizationId, branchId, deviceId, envelope, seq, receivedAt } = params;
    const occurredAt = new Date(envelope.occurredAt);
    const branch = await tx.branch.findFirst({
      where: { id: branchId, organizationId },
      select: { timeZone: true },
    });
    const businessDate = parseBusinessDate(
      formatBusinessDate(occurredAt, branch?.timeZone ?? 'Asia/Yangon'),
    );

    const ctx: SyncOpContext = {
      tx,
      organizationId,
      branchId,
      deviceId,
      opId: envelope.opId,
      deviceSeq: envelope.deviceSeq,
      actorMemberId: envelope.actorMemberId,
      occurredAt,
      receivedAt,
      businessDate,
      seq,
    };

    const access = await loadMemberBranchAccess(
      tx,
      organizationId,
      envelope.actorMemberId,
      branchId,
    );
    let outcome = await this.dispatchByType(ctx, access, envelope);

    if (outcome.kind !== 'APPLIED') {
      return { outcome, savedConflicts: [] };
    }

    const allConflicts: PendingConflict[] = [...outcome.conflicts];

    // C9: Clock skew > 5 minutes flags CLOCK_SKEW (never rejects facts).
    const skewMs = Math.abs(receivedAt.getTime() - occurredAt.getTime());
    if (skewMs > CLOCK_SKEW_THRESHOLD_MS && envelope.type !== 'audit.record') {
      allConflicts.push({
        type: 'CLOCK_SKEW',
        severity: 'INFO',
        entityType: 'device',
        entityId: deviceId,
        branchId,
        details: {
          occurredAt: occurredAt.toISOString(),
          receivedAt: receivedAt.toISOString(),
          skewMs,
        },
      });
    }

    const savedConflicts: ConflictSummary[] = [];
    const changeEntries = [...outcome.changes];

    for (const c of allConflicts) {
      const conflictId = uuidv7();
      await tx.syncConflict.create({
        data: {
          id: conflictId,
          organizationId,
          branchId: c.branchId ?? branchId,
          opId: envelope.opId,
          deviceId,
          type: c.type,
          severity: c.severity,
          entityType: c.entityType,
          entityId: c.entityId,
          details: c.details as Prisma.InputJsonValue,
          status: 'OPEN',
          lastSeq: seq,
        },
      });
      changeEntries.push({
        entityType: 'sync_conflict',
        entityId: conflictId,
        branchId: c.branchId ?? branchId,
        action: 'UPSERT',
      });
      savedConflicts.push({
        id: conflictId,
        type: c.type,
        severity: c.severity,
        entityType: c.entityType,
        entityId: c.entityId,
        details: c.details,
      });
    }

    // Deduplicate change entries by (entityType, entityId) within one seq (PK of change_log).
    const deduped = new Map<string, (typeof changeEntries)[number]>();
    for (const entry of changeEntries) {
      deduped.set(`${entry.entityType}:${entry.entityId}`, entry);
    }
    if (deduped.size > 0) {
      await this.changes.record(tx, organizationId, seq, [...deduped.values()]);
    }

    outcome = applied([...deduped.values()], allConflicts, outcome.record);
    return { outcome, savedConflicts };
  }

  private async dispatchByType(
    ctx: SyncOpContext,
    access: Awaited<ReturnType<typeof loadMemberBranchAccess>>,
    envelope: OperationEnvelope,
  ): Promise<HandlerOutcome> {
    switch (envelope.type) {
      case 'sale.complete':
        return handleSaleComplete(
          ctx,
          access,
          envelope.payload as OperationPayload<'sale.complete'>,
        );
      case 'sale.return':
        return handleSaleReturn(ctx, access, envelope.payload as OperationPayload<'sale.return'>);
      case 'customer.create':
        return handleCustomerCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'customer.create'>,
        );
      case 'customer.update':
        return handleCustomerUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'customer.update'>,
        );
      case 'customer.delete':
        return handleCustomerDelete(
          ctx,
          access,
          envelope.payload as OperationPayload<'customer.delete'>,
        );
      case 'customer.recordPayment':
        return handleCustomerRecordPayment(
          ctx,
          access,
          envelope.payload as OperationPayload<'customer.recordPayment'>,
        );
      case 'customer.adjustBalance':
        return handleCustomerAdjustBalance(
          ctx,
          access,
          envelope.payload as OperationPayload<'customer.adjustBalance'>,
        );
      case 'supplier.create':
        return handleSupplierCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'supplier.create'>,
        );
      case 'supplier.update':
        return handleSupplierUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'supplier.update'>,
        );
      case 'supplier.delete':
        return handleSupplierDelete(
          ctx,
          access,
          envelope.payload as OperationPayload<'supplier.delete'>,
        );
      case 'supplier.recordPayment':
        return handleSupplierRecordPayment(
          ctx,
          access,
          envelope.payload as OperationPayload<'supplier.recordPayment'>,
        );
      case 'supplier.adjustBalance':
        return handleSupplierAdjustBalance(
          ctx,
          access,
          envelope.payload as OperationPayload<'supplier.adjustBalance'>,
        );
      case 'category.create':
        return handleCategoryCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'category.create'>,
        );
      case 'category.update':
        return handleCategoryUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'category.update'>,
        );
      case 'category.delete':
        return handleCategoryDelete(
          ctx,
          access,
          envelope.payload as OperationPayload<'category.delete'>,
        );
      case 'product.create':
        return handleProductCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'product.create'>,
          this.entitlements,
        );
      case 'product.update':
        return handleProductUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'product.update'>,
        );
      case 'product.delete':
        return handleProductDelete(
          ctx,
          access,
          envelope.payload as OperationPayload<'product.delete'>,
        );
      case 'variant.create':
        return handleVariantCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'variant.create'>,
        );
      case 'variant.update':
        return handleVariantUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'variant.update'>,
        );
      case 'variant.delete':
        return handleVariantDelete(
          ctx,
          access,
          envelope.payload as OperationPayload<'variant.delete'>,
        );
      case 'barcode.add':
        return handleBarcodeAdd(ctx, access, envelope.payload as OperationPayload<'barcode.add'>);
      case 'barcode.remove':
        return handleBarcodeRemove(
          ctx,
          access,
          envelope.payload as OperationPayload<'barcode.remove'>,
        );
      case 'price.set':
        return handlePriceSet(ctx, access, envelope.payload as OperationPayload<'price.set'>);
      case 'inventory.adjust':
        return handleInventoryAdjust(
          ctx,
          access,
          envelope.payload as OperationPayload<'inventory.adjust'>,
        );
      case 'purchase.create':
        return handlePurchaseCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'purchase.create'>,
        );
      case 'purchase.update':
        return handlePurchaseUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'purchase.update'>,
        );
      case 'purchase.cancel':
        return handlePurchaseCancel(
          ctx,
          access,
          envelope.payload as OperationPayload<'purchase.cancel'>,
        );
      case 'purchase.receive':
        return handlePurchaseReceive(
          ctx,
          access,
          envelope.payload as OperationPayload<'purchase.receive'>,
        );
      case 'purchase.recordPayment':
        return handlePurchaseRecordPayment(
          ctx,
          access,
          envelope.payload as OperationPayload<'purchase.recordPayment'>,
        );
      case 'expense.record':
        return handleExpenseRecord(
          ctx,
          access,
          envelope.payload as OperationPayload<'expense.record'>,
        );
      case 'expense.void':
        return handleExpenseVoid(ctx, access, envelope.payload as OperationPayload<'expense.void'>);
      case 'expenseCategory.create':
        return handleExpenseCategoryCreate(
          ctx,
          access,
          envelope.payload as OperationPayload<'expenseCategory.create'>,
        );
      case 'expenseCategory.update':
        return handleExpenseCategoryUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'expenseCategory.update'>,
        );
      case 'cashSession.open':
        return handleCashSessionOpen(
          ctx,
          access,
          envelope.payload as OperationPayload<'cashSession.open'>,
        );
      case 'cashSession.close':
        return handleCashSessionClose(
          ctx,
          access,
          envelope.payload as OperationPayload<'cashSession.close'>,
        );
      case 'cashMovement.record':
        return handleCashMovementRecord(
          ctx,
          access,
          envelope.payload as OperationPayload<'cashMovement.record'>,
        );
      case 'settings.update':
        return handleSettingsUpdate(
          ctx,
          access,
          envelope.payload as OperationPayload<'settings.update'>,
        );
      case 'audit.record':
        return handleAuditRecord(ctx, access, envelope.payload as OperationPayload<'audit.record'>);
      default:
        return rejected('UNKNOWN_OPERATION', `Unknown operation type`);
    }
  }
}
