import type { Prisma } from '@prisma/client';
import type { OperationPayload } from '@pos/validation';
import { priceSetPermissionFor } from '@pos/domain';
import { BRANCH_SETTING_KEYS, isFixedSettingKey, settingValueSchemaFor } from '@pos/validation';
import { uuidv7 } from '../../common/ids.js';
import type { ChangeEntry } from '../../change/change-recorder.service.js';
import type { EntitlementsService } from '../../entitlements/entitlements.service.js';
import { mergeFields } from '../field-merge.js';
import { memberHasPermission, type MemberBranchAccess } from '../sync-permissions.js';
import {
  applied,
  blocked,
  decimalToMilli,
  milliToDecimal,
  rejected,
  type HandlerOutcome,
  type PendingConflict,
  type SyncOpContext,
} from '../sync.types.js';

async function wouldCreateCategoryCycle(
  tx: Prisma.TransactionClient,
  organizationId: string,
  categoryId: string,
  newParentId: string | null,
): Promise<boolean> {
  if (!newParentId) return false;
  if (newParentId === categoryId) return true;
  let current: string | null = newParentId;
  const visited = new Set<string>([categoryId]);
  while (current) {
    if (visited.has(current)) return true;
    visited.add(current);
    const parent: { parentId: string | null } | null = await tx.productCategory.findFirst({
      where: { id: current, organizationId },
      select: { parentId: true },
    });
    current = parent?.parentId ?? null;
  }
  return false;
}

export async function handleCategoryCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'category.create'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  if (!memberHasPermission(access, 'product.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'category',
      entityId: payload.category.id,
      details: { permission: 'product.manage', actorMemberId },
    });
  }
  const parentId = payload.category.parentId ?? null;
  if (parentId) {
    const parent = await tx.productCategory.findFirst({
      where: { id: parentId, organizationId },
      select: { id: true },
    });
    if (!parent) return blocked(`Parent category ${parentId} not found`);
  }
  const existing = await tx.productCategory.findFirst({
    where: { id: payload.category.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      name: existing.name,
      nameAlt: existing.nameAlt,
      parentId: existing.parentId,
      sortOrder: existing.sortOrder,
      version: existing.version,
      lastSeq: Number(existing.lastSeq ?? seq),
    });
  }
  const created = await tx.productCategory.create({
    data: {
      id: payload.category.id,
      organizationId,
      name: payload.category.name,
      nameAlt: payload.category.nameAlt ?? null,
      parentId,
      sortOrder: payload.category.sortOrder,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied(
    [{ entityType: 'product_category', entityId: created.id, action: 'UPSERT' }],
    conflicts,
    {
      id: created.id,
      name: created.name,
      nameAlt: created.nameAlt,
      parentId: created.parentId,
      sortOrder: created.sortOrder,
      version: created.version,
      lastSeq: Number(seq),
    },
  );
}

export async function handleCategoryUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'category.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.productCategory.findFirst({
    where: { id: payload.id, organizationId },
  });
  if (!row) return blocked(`Category ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'product_category',
          entityId: row.id,
          details: { reason: 'DELETED', refused: payload.changes },
        },
      ],
      { id: row.id, deletedAt: row.deletedAt.toISOString(), version: row.version },
    );
  }
  const refusedFields = new Map<
    string,
    { type: PendingConflict['type']; severity: PendingConflict['severity']; reason?: string }
  >();
  if (payload.changes.parentId !== undefined && payload.changes.parentId !== null) {
    const parent = await tx.productCategory.findFirst({
      where: { id: payload.changes.parentId, organizationId },
      select: { id: true },
    });
    if (!parent) return blocked(`Parent category ${payload.changes.parentId} not found`);
    if (await wouldCreateCategoryCycle(tx, organizationId, row.id, payload.changes.parentId)) {
      refusedFields.set('parentId', {
        type: 'FIELD_CLASH',
        severity: 'WARNING',
        reason: 'CATEGORY_CYCLE',
      });
    }
  }
  const merged = mergeFields({
    entityType: 'product_category',
    entityId: row.id,
    current: {
      name: row.name,
      nameAlt: row.nameAlt,
      parentId: row.parentId,
      sortOrder: row.sortOrder,
    },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
    refusedFields,
  });
  let updated = row;
  const changes: ChangeEntry[] = [];
  if (merged.changed) {
    updated = await tx.productCategory.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.name !== undefined ? { name: merged.updates.name as string } : {}),
        ...(merged.updates.nameAlt !== undefined
          ? { nameAlt: merged.updates.nameAlt as string | null }
          : {}),
        ...(merged.updates.parentId !== undefined
          ? { parentId: merged.updates.parentId as string | null }
          : {}),
        ...(merged.updates.sortOrder !== undefined
          ? { sortOrder: merged.updates.sortOrder as number }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'product_category', entityId: updated.id, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    name: updated.name,
    nameAlt: updated.nameAlt,
    parentId: updated.parentId,
    sortOrder: updated.sortOrder,
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handleCategoryDelete(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'category.delete'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.productCategory.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Category ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied([], [], {
      id: row.id,
      deletedAt: row.deletedAt.toISOString(),
      version: row.version,
    });
  }
  const updated = await tx.productCategory.update({
    where: { id: row.id },
    data: {
      deletedAt: occurredAt,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'product_category', entityId: row.id, action: 'DELETE' }], [], {
    id: updated.id,
    deletedAt: updated.deletedAt?.toISOString(),
    version: updated.version,
  });
}

export async function handleProductCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'product.create'>,
  entitlements: EntitlementsService,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];

  if (!memberHasPermission(access, 'product.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'product',
      entityId: payload.product.id,
      branchId,
      details: { permission: 'product.manage', actorMemberId },
    });
  }

  // Validate foreign references.
  if (payload.product.categoryId) {
    const cat = await tx.productCategory.findFirst({
      where: { id: payload.product.categoryId, organizationId },
      select: { id: true },
    });
    if (!cat) return blocked(`Category ${payload.product.categoryId} not found`);
  }
  if (payload.product.taxRateId) {
    const tax = await tx.taxRate.findFirst({
      where: { id: payload.product.taxRateId, organizationId },
      select: { id: true },
    });
    if (!tax) return blocked(`Tax rate ${payload.product.taxRateId} not found`);
  }
  for (const v of payload.variants) {
    const baseUnit = await tx.unit.findFirst({
      where: { id: v.baseUnitId, organizationId },
      select: { id: true },
    });
    if (!baseUnit) return blocked(`Unit ${v.baseUnitId} not found`);
    for (const u of v.units) {
      const unit = await tx.unit.findFirst({
        where: { id: u.unitId, organizationId },
        select: { id: true },
      });
      if (!unit) return blocked(`Unit ${u.unitId} not found`);
    }
  }

  // Check products.max entitlement: apply and flag ENTITLEMENT_EXCEEDED (never reject offline create!).
  const activeCount = await tx.product.count({
    where: { organizationId, deletedAt: null },
  });
  const entState = await entitlements.getSubscriptionState(tx, organizationId);
  const maxProducts = entState.entitlements['products.max'];
  if (typeof maxProducts === 'number' && activeCount >= maxProducts) {
    conflicts.push({
      type: 'ENTITLEMENT_EXCEEDED',
      severity: 'INFO',
      entityType: 'product',
      entityId: payload.product.id,
      branchId,
      details: { entitlement: 'products.max', limit: maxProducts, currentCount: activeCount },
    });
  }

  const existing = await tx.product.findFirst({
    where: { id: payload.product.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      name: existing.name,
      version: existing.version,
      lastSeq: Number(existing.lastSeq ?? seq),
    });
  }

  await tx.product.create({
    data: {
      id: payload.product.id,
      organizationId,
      categoryId: payload.product.categoryId ?? null,
      name: payload.product.name,
      nameAlt: payload.product.nameAlt ?? null,
      description: payload.product.description ?? null,
      taxRateId: payload.product.taxRateId ?? null,
      trackStock: payload.product.trackStock,
      isActive: payload.product.isActive,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  changes.push({ entityType: 'product', entityId: payload.product.id, action: 'UPSERT' });

  for (const v of payload.variants) {
    if (v.sku) {
      const dupSku = await tx.productVariant.findFirst({
        where: { organizationId, sku: v.sku, deletedAt: null },
        select: { id: true },
      });
      if (dupSku) {
        conflicts.push({
          type: 'DUPLICATE_SKU',
          severity: 'WARNING',
          entityType: 'product_variant',
          entityId: v.id,
          branchId,
          details: { sku: v.sku, existingVariantId: dupSku.id },
        });
      }
    }

    await tx.productVariant.create({
      data: {
        id: v.id,
        organizationId,
        productId: payload.product.id,
        name: v.name,
        sku: v.sku ?? null,
        baseUnitId: v.baseUnitId,
        standardCost:
          v.standardCost !== undefined && v.standardCost !== null ? BigInt(v.standardCost) : null,
        lowStockThreshold:
          v.lowStockThresholdMilli !== undefined && v.lowStockThresholdMilli !== null
            ? milliToDecimal(v.lowStockThresholdMilli)
            : null,
        isDefault: v.isDefault,
        isActive: v.isActive,
        version: 1,
        createdBy: actorMemberId,
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'product_variant', entityId: v.id, action: 'UPSERT' });

    for (const u of v.units) {
      await tx.productUnit.create({
        data: {
          id: u.id,
          organizationId,
          variantId: v.id,
          unitId: u.unitId,
          factor: milliToDecimal(u.factorMilli),
          isBase: u.isBase,
          version: 1,
          createdBy: actorMemberId,
          updatedBy: actorMemberId,
          updatedAt: occurredAt,
          lastSeq: seq,
        },
      });
      changes.push({ entityType: 'product_unit', entityId: u.id, action: 'UPSERT' });
    }

    for (const b of v.barcodes) {
      const dupBc = await tx.productBarcode.findFirst({
        where: { organizationId, code: b.code, deletedAt: null },
        select: { id: true, variantId: true },
      });
      if (dupBc) {
        conflicts.push({
          type: 'DUPLICATE_BARCODE',
          severity: 'WARNING',
          entityType: 'product_barcode',
          entityId: b.id,
          branchId,
          details: {
            code: b.code,
            existingBarcodeId: dupBc.id,
            existingVariantId: dupBc.variantId,
          },
        });
      }
      await tx.productBarcode.create({
        data: {
          id: b.id,
          organizationId,
          variantId: v.id,
          productUnitId: b.productUnitId ?? null,
          code: b.code,
          version: 1,
          createdBy: actorMemberId,
          updatedBy: actorMemberId,
          updatedAt: occurredAt,
          lastSeq: seq,
        },
      });
      changes.push({ entityType: 'product_barcode', entityId: b.id, action: 'UPSERT' });
    }

    // Price permissions (SECURITY §3.1, CONFLICT_RESOLUTION §4): create without unpermitted prices and flag.
    for (const pr of v.prices) {
      const reqPerm = priceSetPermissionFor({
        priceType: pr.priceType,
        hasExistingTargetPrice: false,
        hasBaseRetailPrice: false,
      });
      if (!memberHasPermission(access, reqPerm)) {
        conflicts.push({
          type: 'ACTOR_NOT_PERMITTED',
          severity: 'WARNING',
          entityType: 'product_price',
          entityId: pr.id,
          branchId,
          details: {
            permission: reqPerm,
            field: 'price',
            priceType: pr.priceType,
            refusedAmount: pr.amount,
          },
        });
        continue;
      }
      await tx.productPrice.create({
        data: {
          id: pr.id,
          organizationId,
          variantId: v.id,
          productUnitId: pr.productUnitId,
          priceType: pr.priceType,
          branchId: pr.branchId ?? null,
          amount: BigInt(pr.amount),
          version: 1,
          createdBy: actorMemberId,
          updatedBy: actorMemberId,
          updatedAt: occurredAt,
          lastSeq: seq,
        },
      });
      changes.push({
        entityType: 'product_price',
        entityId: pr.id,
        branchId: pr.branchId ?? null,
        action: 'UPSERT',
      });
    }
  }

  return applied(changes, conflicts, {
    id: payload.product.id,
    name: payload.product.name,
    version: 1,
    lastSeq: Number(seq),
  });
}

export async function handleProductUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'product.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.product.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Product ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'product',
          entityId: row.id,
          details: { reason: 'DELETED', refused: payload.changes },
        },
      ],
      { id: row.id, deletedAt: row.deletedAt.toISOString(), version: row.version },
    );
  }
  if (payload.changes.categoryId !== undefined && payload.changes.categoryId !== null) {
    const cat = await tx.productCategory.findFirst({
      where: { id: payload.changes.categoryId, organizationId },
      select: { id: true },
    });
    if (!cat) return blocked(`Category ${payload.changes.categoryId} not found`);
  }
  if (payload.changes.taxRateId !== undefined && payload.changes.taxRateId !== null) {
    const tax = await tx.taxRate.findFirst({
      where: { id: payload.changes.taxRateId, organizationId },
      select: { id: true },
    });
    if (!tax) return blocked(`Tax rate ${payload.changes.taxRateId} not found`);
  }
  const merged = mergeFields({
    entityType: 'product',
    entityId: row.id,
    current: {
      name: row.name,
      nameAlt: row.nameAlt,
      description: row.description,
      categoryId: row.categoryId,
      taxRateId: row.taxRateId,
      trackStock: row.trackStock,
      isActive: row.isActive,
    },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
  });
  let updated = row;
  const changes: ChangeEntry[] = [];
  if (merged.changed) {
    updated = await tx.product.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.name !== undefined ? { name: merged.updates.name as string } : {}),
        ...(merged.updates.nameAlt !== undefined
          ? { nameAlt: merged.updates.nameAlt as string | null }
          : {}),
        ...(merged.updates.description !== undefined
          ? { description: merged.updates.description as string | null }
          : {}),
        ...(merged.updates.categoryId !== undefined
          ? { categoryId: merged.updates.categoryId as string | null }
          : {}),
        ...(merged.updates.taxRateId !== undefined
          ? { taxRateId: merged.updates.taxRateId as string | null }
          : {}),
        ...(merged.updates.trackStock !== undefined
          ? { trackStock: merged.updates.trackStock as boolean }
          : {}),
        ...(merged.updates.isActive !== undefined
          ? { isActive: merged.updates.isActive as boolean }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'product', entityId: updated.id, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    name: updated.name,
    nameAlt: updated.nameAlt,
    description: updated.description,
    categoryId: updated.categoryId,
    taxRateId: updated.taxRateId,
    trackStock: updated.trackStock,
    isActive: updated.isActive,
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handleProductDelete(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'product.delete'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.product.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Product ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied([], [], {
      id: row.id,
      deletedAt: row.deletedAt.toISOString(),
      version: row.version,
    });
  }
  const updated = await tx.product.update({
    where: { id: row.id },
    data: {
      deletedAt: occurredAt,
      isActive: false,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'product', entityId: row.id, action: 'DELETE' }], [], {
    id: updated.id,
    deletedAt: updated.deletedAt?.toISOString(),
    version: updated.version,
  });
}

export async function handleVariantCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'variant.create'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  const changes: ChangeEntry[] = [];
  if (!memberHasPermission(access, 'product.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'product_variant',
      entityId: payload.variant.id,
      branchId,
      details: { permission: 'product.manage', actorMemberId },
    });
  }
  const prod = await tx.product.findFirst({
    where: { id: payload.variant.productId, organizationId },
    select: { id: true },
  });
  if (!prod) return blocked(`Product ${payload.variant.productId} not found`);

  const baseUnit = await tx.unit.findFirst({
    where: { id: payload.variant.baseUnitId, organizationId },
    select: { id: true },
  });
  if (!baseUnit) return blocked(`Unit ${payload.variant.baseUnitId} not found`);

  const existing = await tx.productVariant.findFirst({
    where: { id: payload.variant.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, { id: existing.id, version: existing.version });
  }
  if (payload.variant.sku) {
    const dupSku = await tx.productVariant.findFirst({
      where: { organizationId, sku: payload.variant.sku, deletedAt: null },
      select: { id: true },
    });
    if (dupSku) {
      conflicts.push({
        type: 'DUPLICATE_SKU',
        severity: 'WARNING',
        entityType: 'product_variant',
        entityId: payload.variant.id,
        branchId,
        details: { sku: payload.variant.sku, existingVariantId: dupSku.id },
      });
    }
  }
  await tx.productVariant.create({
    data: {
      id: payload.variant.id,
      organizationId,
      productId: payload.variant.productId,
      name: payload.variant.name,
      sku: payload.variant.sku ?? null,
      baseUnitId: payload.variant.baseUnitId,
      standardCost:
        payload.variant.standardCost !== undefined && payload.variant.standardCost !== null
          ? BigInt(payload.variant.standardCost)
          : null,
      lowStockThreshold:
        payload.variant.lowStockThresholdMilli !== undefined &&
        payload.variant.lowStockThresholdMilli !== null
          ? milliToDecimal(payload.variant.lowStockThresholdMilli)
          : null,
      isDefault: payload.variant.isDefault,
      isActive: payload.variant.isActive,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  changes.push({ entityType: 'product_variant', entityId: payload.variant.id, action: 'UPSERT' });

  for (const u of payload.units) {
    await tx.productUnit.create({
      data: {
        id: u.id,
        organizationId,
        variantId: payload.variant.id,
        unitId: u.unitId,
        factor: milliToDecimal(u.factorMilli),
        isBase: u.isBase,
        version: 1,
        createdBy: actorMemberId,
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'product_unit', entityId: u.id, action: 'UPSERT' });
  }
  for (const b of payload.barcodes) {
    await tx.productBarcode.create({
      data: {
        id: b.id,
        organizationId,
        variantId: payload.variant.id,
        productUnitId: b.productUnitId ?? null,
        code: b.code,
        version: 1,
        createdBy: actorMemberId,
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'product_barcode', entityId: b.id, action: 'UPSERT' });
  }
  for (const pr of payload.prices) {
    const reqPerm = priceSetPermissionFor({
      priceType: pr.priceType,
      hasExistingTargetPrice: false,
      hasBaseRetailPrice: false,
    });
    if (!memberHasPermission(access, reqPerm)) {
      conflicts.push({
        type: 'ACTOR_NOT_PERMITTED',
        severity: 'WARNING',
        entityType: 'product_price',
        entityId: pr.id,
        branchId,
        details: { permission: reqPerm, refusedAmount: pr.amount },
      });
      continue;
    }
    await tx.productPrice.create({
      data: {
        id: pr.id,
        organizationId,
        variantId: payload.variant.id,
        productUnitId: pr.productUnitId,
        priceType: pr.priceType,
        branchId: pr.branchId ?? null,
        amount: BigInt(pr.amount),
        version: 1,
        createdBy: actorMemberId,
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({
      entityType: 'product_price',
      entityId: pr.id,
      branchId: pr.branchId ?? null,
      action: 'UPSERT',
    });
  }
  return applied(changes, conflicts, {
    id: payload.variant.id,
    name: payload.variant.name,
    version: 1,
    lastSeq: Number(seq),
  });
}

export async function handleVariantUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'variant.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  if (
    payload.changes.standardCost !== undefined &&
    !memberHasPermission(access, 'product.cost.update')
  ) {
    return rejected('FORBIDDEN', 'Missing product.cost.update permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.productVariant.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Variant ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'product_variant',
          entityId: row.id,
          details: { reason: 'DELETED', refused: payload.changes },
        },
      ],
      { id: row.id, deletedAt: row.deletedAt.toISOString(), version: row.version },
    );
  }
  const merged = mergeFields({
    entityType: 'product_variant',
    entityId: row.id,
    current: {
      name: row.name,
      sku: row.sku,
      baseUnitId: row.baseUnitId,
      standardCost: row.standardCost !== null ? Number(row.standardCost) : null,
      lowStockThresholdMilli:
        row.lowStockThreshold !== null ? decimalToMilli(row.lowStockThreshold) : null,
      isDefault: row.isDefault,
      isActive: row.isActive,
    },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
  });
  let updated = row;
  const changes: ChangeEntry[] = [];
  if (merged.changed) {
    updated = await tx.productVariant.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.name !== undefined ? { name: merged.updates.name as string } : {}),
        ...(merged.updates.sku !== undefined ? { sku: merged.updates.sku as string | null } : {}),
        ...(merged.updates.baseUnitId !== undefined
          ? { baseUnitId: merged.updates.baseUnitId as string }
          : {}),
        ...(merged.updates.standardCost !== undefined
          ? {
              standardCost:
                merged.updates.standardCost !== null
                  ? BigInt(merged.updates.standardCost as number)
                  : null,
            }
          : {}),
        ...(merged.updates.lowStockThresholdMilli !== undefined
          ? {
              lowStockThreshold:
                merged.updates.lowStockThresholdMilli !== null
                  ? milliToDecimal(merged.updates.lowStockThresholdMilli as number)
                  : null,
            }
          : {}),
        ...(merged.updates.isDefault !== undefined
          ? { isDefault: merged.updates.isDefault as boolean }
          : {}),
        ...(merged.updates.isActive !== undefined
          ? { isActive: merged.updates.isActive as boolean }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'product_variant', entityId: updated.id, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    name: updated.name,
    sku: updated.sku,
    standardCost: updated.standardCost !== null ? Number(updated.standardCost) : null,
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handleVariantDelete(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'variant.delete'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.productVariant.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Variant ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied([], [], {
      id: row.id,
      deletedAt: row.deletedAt.toISOString(),
      version: row.version,
    });
  }
  const updated = await tx.productVariant.update({
    where: { id: row.id },
    data: {
      deletedAt: occurredAt,
      isActive: false,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'product_variant', entityId: row.id, action: 'DELETE' }], [], {
    id: updated.id,
    deletedAt: updated.deletedAt?.toISOString(),
    version: updated.version,
  });
}

export async function handleBarcodeAdd(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'barcode.add'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  if (!memberHasPermission(access, 'product.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'product_barcode',
      entityId: payload.barcode.id,
      branchId,
      details: { permission: 'product.manage', actorMemberId },
    });
  }
  const variant = await tx.productVariant.findFirst({
    where: { id: payload.barcode.variantId, organizationId },
    select: { id: true },
  });
  if (!variant) return blocked(`Variant ${payload.barcode.variantId} not found`);

  const dup = await tx.productBarcode.findFirst({
    where: { organizationId, code: payload.barcode.code, deletedAt: null },
    select: { id: true, variantId: true },
  });
  if (dup) {
    conflicts.push({
      type: 'DUPLICATE_BARCODE',
      severity: 'WARNING',
      entityType: 'product_barcode',
      entityId: payload.barcode.id,
      branchId,
      details: {
        code: payload.barcode.code,
        existingBarcodeId: dup.id,
        existingVariantId: dup.variantId,
      },
    });
  }
  const existing = await tx.productBarcode.findFirst({
    where: { id: payload.barcode.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      code: existing.code,
      version: existing.version,
    });
  }
  const created = await tx.productBarcode.create({
    data: {
      id: payload.barcode.id,
      organizationId,
      variantId: payload.barcode.variantId,
      productUnitId: payload.barcode.productUnitId ?? null,
      code: payload.barcode.code,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied(
    [{ entityType: 'product_barcode', entityId: created.id, action: 'UPSERT' }],
    conflicts,
    { id: created.id, variantId: created.variantId, code: created.code, version: created.version },
  );
}

export async function handleBarcodeRemove(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'barcode.remove'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'product.manage')) {
    return rejected('FORBIDDEN', 'Missing product.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.productBarcode.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Barcode ${payload.id} not found`);
  if (row.deletedAt !== null) {
    return applied([], [], {
      id: row.id,
      deletedAt: row.deletedAt.toISOString(),
      version: row.version,
    });
  }
  const updated = await tx.productBarcode.update({
    where: { id: row.id },
    data: {
      deletedAt: occurredAt,
      version: { increment: 1 },
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied([{ entityType: 'product_barcode', entityId: row.id, action: 'DELETE' }], [], {
    id: updated.id,
    deletedAt: updated.deletedAt?.toISOString(),
    version: updated.version,
  });
}

export async function handlePriceSet(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'price.set'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const variant = await tx.productVariant.findFirst({
    where: { id: payload.variantId, organizationId },
    select: { id: true },
  });
  if (!variant) return blocked(`Variant ${payload.variantId} not found`);
  const pu = await tx.productUnit.findFirst({
    where: { id: payload.productUnitId, organizationId },
    select: { id: true },
  });
  if (!pu) return blocked(`ProductUnit ${payload.productUnitId} not found`);

  const existing = await tx.productPrice.findFirst({
    where: {
      organizationId,
      variantId: payload.variantId,
      productUnitId: payload.productUnitId,
      priceType: payload.priceType,
      branchId: payload.branchId,
      deletedAt: null,
    },
  });
  const baseRetail =
    payload.priceType === 'RETAIL' && payload.branchId !== null
      ? await tx.productPrice.findFirst({
          where: {
            organizationId,
            variantId: payload.variantId,
            productUnitId: payload.productUnitId,
            priceType: 'RETAIL',
            branchId: null,
            deletedAt: null,
          },
          select: { id: true },
        })
      : null;

  const requiredPerm = priceSetPermissionFor({
    priceType: payload.priceType,
    hasExistingTargetPrice: existing !== null,
    hasBaseRetailPrice: baseRetail !== null,
  });
  if (!memberHasPermission(access, requiredPerm)) {
    return rejected('FORBIDDEN', `Missing ${requiredPerm} permission`);
  }

  const currentAmount = existing ? Number(existing.amount) : null;
  if (currentAmount === payload.amount) {
    return applied([], [], {
      id: existing?.id,
      variantId: payload.variantId,
      productUnitId: payload.productUnitId,
      priceType: payload.priceType,
      branchId: payload.branchId,
      amount: payload.amount,
      version: existing?.version ?? 1,
    });
  }

  if (currentAmount !== payload.baseAmount) {
    // Field clash on price: keep server value, record conflict (CONFLICT_RESOLUTION §4).
    const entityId = existing?.id ?? payload.variantId;
    return applied(
      [],
      [
        {
          type: 'FIELD_CLASH',
          severity: 'WARNING',
          entityType: 'product_price',
          entityId,
          branchId: payload.branchId,
          details: {
            field: 'amount',
            base: payload.baseAmount,
            server: currentAmount,
            refused: payload.amount,
            variantId: payload.variantId,
            productUnitId: payload.productUnitId,
            priceType: payload.priceType,
          },
        },
      ],
      {
        id: existing?.id ?? null,
        variantId: payload.variantId,
        productUnitId: payload.productUnitId,
        priceType: payload.priceType,
        branchId: payload.branchId,
        amount: currentAmount,
        version: existing?.version ?? 0,
      },
    );
  }

  let row;
  if (existing) {
    row = await tx.productPrice.update({
      where: { id: existing.id },
      data: {
        amount: BigInt(payload.amount),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
  } else {
    row = await tx.productPrice.create({
      data: {
        id: uuidv7(),
        organizationId,
        variantId: payload.variantId,
        productUnitId: payload.productUnitId,
        priceType: payload.priceType,
        branchId: payload.branchId,
        amount: BigInt(payload.amount),
        version: 1,
        createdBy: actorMemberId,
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
  }

  return applied(
    [{ entityType: 'product_price', entityId: row.id, branchId: row.branchId, action: 'UPSERT' }],
    [],
    {
      id: row.id,
      variantId: row.variantId,
      productUnitId: row.productUnitId,
      priceType: row.priceType,
      branchId: row.branchId,
      amount: Number(row.amount),
      version: row.version,
      lastSeq: Number(seq),
    },
  );
}

export async function handleExpenseCategoryCreate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'expenseCategory.create'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const conflicts: PendingConflict[] = [];
  if (!memberHasPermission(access, 'expense.manage')) {
    conflicts.push({
      type: 'ACTOR_NOT_PERMITTED',
      severity: 'CRITICAL',
      entityType: 'expense_category',
      entityId: payload.category.id,
      details: { permission: 'expense.manage', actorMemberId },
    });
  }
  const existing = await tx.expenseCategory.findFirst({
    where: { id: payload.category.id, organizationId },
  });
  if (existing) {
    return applied([], conflicts, {
      id: existing.id,
      name: existing.name,
      version: existing.version,
    });
  }
  const created = await tx.expenseCategory.create({
    data: {
      id: payload.category.id,
      organizationId,
      name: payload.category.name,
      nameAlt: payload.category.nameAlt ?? null,
      isActive: payload.category.isActive,
      version: 1,
      createdBy: actorMemberId,
      updatedBy: actorMemberId,
      updatedAt: occurredAt,
      lastSeq: seq,
    },
  });
  return applied(
    [{ entityType: 'expense_category', entityId: created.id, action: 'UPSERT' }],
    conflicts,
    {
      id: created.id,
      name: created.name,
      nameAlt: created.nameAlt,
      isActive: created.isActive,
      version: created.version,
      lastSeq: Number(seq),
    },
  );
}

export async function handleExpenseCategoryUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'expenseCategory.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'expense.manage')) {
    return rejected('FORBIDDEN', 'Missing expense.manage permission');
  }
  const { tx, organizationId, seq, actorMemberId, occurredAt } = ctx;
  const row = await tx.expenseCategory.findFirst({ where: { id: payload.id, organizationId } });
  if (!row) return blocked(`Expense category ${payload.id} not found`);
  const merged = mergeFields({
    entityType: 'expense_category',
    entityId: row.id,
    current: { name: row.name, nameAlt: row.nameAlt, isActive: row.isActive },
    base: payload.base as Record<string, unknown>,
    changes: payload.changes as Record<string, unknown>,
  });
  let updated = row;
  const changes: ChangeEntry[] = [];
  if (merged.changed) {
    updated = await tx.expenseCategory.update({
      where: { id: row.id },
      data: {
        ...(merged.updates.name !== undefined ? { name: merged.updates.name as string } : {}),
        ...(merged.updates.nameAlt !== undefined
          ? { nameAlt: merged.updates.nameAlt as string | null }
          : {}),
        ...(merged.updates.isActive !== undefined
          ? { isActive: merged.updates.isActive as boolean }
          : {}),
        version: { increment: 1 },
        updatedBy: actorMemberId,
        updatedAt: occurredAt,
        lastSeq: seq,
      },
    });
    changes.push({ entityType: 'expense_category', entityId: updated.id, action: 'UPSERT' });
  }
  return applied(changes, merged.conflicts, {
    id: updated.id,
    name: updated.name,
    nameAlt: updated.nameAlt,
    isActive: updated.isActive,
    version: updated.version,
    lastSeq: Number(updated.lastSeq ?? seq),
  });
}

export async function handleSettingsUpdate(
  ctx: SyncOpContext,
  access: MemberBranchAccess,
  payload: OperationPayload<'settings.update'>,
): Promise<HandlerOutcome> {
  if (!memberHasPermission(access, 'settings.manage')) {
    return rejected('FORBIDDEN', 'Missing settings.manage permission');
  }
  const schema = settingValueSchemaFor(payload.key);
  if (!schema) return rejected('UNKNOWN_SETTING', `Unknown setting key: ${payload.key}`);
  const parsedVal = schema.safeParse(payload.value);
  if (!parsedVal.success) return rejected('VALIDATION_FAILED', 'Invalid setting value');
  if (
    payload.scope === 'BRANCH' &&
    isFixedSettingKey(payload.key) &&
    !BRANCH_SETTING_KEYS.has(payload.key)
  ) {
    return rejected('VALIDATION_FAILED', 'Setting key cannot be set at branch scope');
  }

  const { tx, organizationId, branchId, seq, actorMemberId, occurredAt } = ctx;
  if (payload.scope === 'ORGANIZATION') {
    const existing = await tx.organizationSetting.findUnique({
      where: { organizationId_key: { organizationId, key: payload.key } },
    });
    const merged = mergeFields({
      entityType: 'setting',
      entityId: existing?.id ?? uuidv7(),
      current: { value: existing?.value ?? null },
      base: { value: payload.base ?? null },
      changes: { value: parsedVal.data },
    });
    if (!merged.changed && merged.conflicts.length > 0) {
      return applied([], merged.conflicts, {
        key: payload.key,
        scope: 'ORGANIZATION',
        value: existing?.value ?? null,
        version: existing?.version ?? 0,
      });
    }
    const row = existing
      ? await tx.organizationSetting.update({
          where: { id: existing.id },
          data: {
            value: parsedVal.data as Prisma.InputJsonValue,
            version: { increment: 1 },
            updatedBy: actorMemberId,
            updatedAt: occurredAt,
            lastSeq: seq,
          },
        })
      : await tx.organizationSetting.create({
          data: {
            id: uuidv7(),
            organizationId,
            key: payload.key,
            value: parsedVal.data as Prisma.InputJsonValue,
            version: 1,
            createdBy: actorMemberId,
            updatedBy: actorMemberId,
            updatedAt: occurredAt,
            lastSeq: seq,
          },
        });
    return applied(
      [{ entityType: 'setting', entityId: row.id, action: 'UPSERT' }],
      merged.conflicts,
      { id: row.id, key: row.key, scope: 'ORGANIZATION', value: row.value, version: row.version },
    );
  }

  // BRANCH scope
  const existing = await tx.branchSetting.findUnique({
    where: { organizationId_branchId_key: { organizationId, branchId, key: payload.key } },
  });
  const merged = mergeFields({
    entityType: 'setting',
    entityId: existing?.id ?? uuidv7(),
    branchId,
    current: { value: existing?.value ?? null },
    base: { value: payload.base ?? null },
    changes: { value: parsedVal.data },
  });
  if (!merged.changed && merged.conflicts.length > 0) {
    return applied([], merged.conflicts, {
      key: payload.key,
      scope: 'BRANCH',
      branchId,
      value: existing?.value ?? null,
      version: existing?.version ?? 0,
    });
  }
  const row = existing
    ? await tx.branchSetting.update({
        where: { id: existing.id },
        data: {
          value: parsedVal.data as Prisma.InputJsonValue,
          version: { increment: 1 },
          updatedBy: actorMemberId,
          updatedAt: occurredAt,
          lastSeq: seq,
        },
      })
    : await tx.branchSetting.create({
        data: {
          id: uuidv7(),
          organizationId,
          branchId,
          key: payload.key,
          value: parsedVal.data as Prisma.InputJsonValue,
          version: 1,
          createdBy: actorMemberId,
          updatedBy: actorMemberId,
          updatedAt: occurredAt,
          lastSeq: seq,
        },
      });
  return applied(
    [{ entityType: 'setting', entityId: row.id, branchId, action: 'UPSERT' }],
    merged.conflicts,
    { id: row.id, key: row.key, scope: 'BRANCH', branchId, value: row.value, version: row.version },
  );
}

export async function handleAuditRecord(
  ctx: SyncOpContext,
  _access: MemberBranchAccess,
  payload: OperationPayload<'audit.record'>,
): Promise<HandlerOutcome> {
  const { tx, organizationId, deviceId, actorMemberId, occurredAt, receivedAt } = ctx;
  await tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId,
      actorType: 'DEVICE',
      actorId: actorMemberId,
      deviceId,
      action: `device.${payload.event}`,
      entityType: 'device',
      entityId: deviceId,
      after: payload.details as Prisma.InputJsonValue,
      occurredAt,
      receivedAt,
    },
  });
  return applied([], []);
}
