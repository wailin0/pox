import type { Prisma } from '@prisma/client';
import {
  bigIntToNullableNumber,
  bigIntToNumber,
  decimalToE4,
  decimalToMilli,
  isoDateOnly,
} from './sync.types.js';

/**
 * Serializes any synced entity into its camelCase wire DTO for pull and bootstrap
 * (API_SPECIFICATION §1.2). Never includes `organizationId` or password hashes.
 * `pinVerifier` is included ONLY for members assigned to the requesting device's branch.
 */
export async function loadEntityDataForDevice(
  tx: Prisma.TransactionClient,
  organizationId: string,
  branchId: string,
  entityType: string,
  entityId: string,
): Promise<Record<string, unknown> | null> {
  switch (entityType) {
    case 'organization': {
      const row = await tx.organization.findFirst({ where: { id: entityId, deletedAt: null } });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        currencyCode: row.currencyCode,
        currencyExponent: row.currencyExponent,
        defaultLocale: row.defaultLocale,
        status: row.status,
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    case 'branch': {
      const row = await tx.branch.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        code: row.code,
        name: row.name,
        address: row.address,
        phone: row.phone,
        timeZone: row.timeZone,
        isActive: row.isActive,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'member': {
      const row = await tx.organizationMember.findFirst({
        where: { id: entityId, organizationId },
        include: {
          user: { select: { id: true, name: true, locale: true, status: true } },
          userRoles: {
            include: {
              role: { include: { rolePermissions: { include: { permission: true } } } },
            },
          },
        },
      });
      if (!row) return null;
      const branchRoles = row.userRoles.filter(
        (ur) => ur.role.deletedAt === null && (ur.branchId === null || ur.branchId === branchId),
      );
      const permissions = new Set<string>();
      for (const ur of branchRoles) {
        for (const rp of ur.role.rolePermissions) permissions.add(rp.permission.code);
      }
      return {
        id: row.id,
        userId: row.userId,
        displayName: row.displayName,
        status: row.status,
        permissionsVersion: row.permissionsVersion,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
        roles: branchRoles.map((ur) => ({ roleId: ur.roleId, branchId: ur.branchId })),
        permissions: [...permissions].sort(),
        // SECURITY §2: pinVerifier only sent to devices of branches the member works in.
        ...(branchRoles.length > 0 && row.status === 'ACTIVE' && row.deletedAt === null
          ? { pinVerifier: row.pinVerifier }
          : {}),
      };
    }
    case 'role': {
      const row = await tx.role.findFirst({
        where: { id: entityId, organizationId },
        include: { rolePermissions: { include: { permission: true } } },
      });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        isSystem: row.isSystem,
        permissions: row.rolePermissions.map((rp) => rp.permission.code).sort(),
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'setting': {
      const orgRow = await tx.organizationSetting.findFirst({
        where: { id: entityId, organizationId },
      });
      if (orgRow) {
        return {
          id: orgRow.id,
          key: orgRow.key,
          value: orgRow.value,
          scope: 'ORGANIZATION',
          branchId: null,
          version: orgRow.version,
          lastSeq: bigIntToNullableNumber(orgRow.lastSeq),
        };
      }
      const brRow = await tx.branchSetting.findFirst({
        where: { id: entityId, organizationId },
      });
      if (!brRow) return null;
      return {
        id: brRow.id,
        key: brRow.key,
        value: brRow.value,
        scope: 'BRANCH',
        branchId: brRow.branchId,
        version: brRow.version,
        lastSeq: bigIntToNullableNumber(brRow.lastSeq),
      };
    }
    case 'unit': {
      const row = await tx.unit.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        code: row.code,
        nameEn: row.nameEn,
        nameMy: row.nameMy,
        allowsFraction: row.allowsFraction,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'tax_rate': {
      const row = await tx.taxRate.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        rateBp: row.rateBp,
        isInclusive: row.isInclusive,
        isActive: row.isActive,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'product_category': {
      const row = await tx.productCategory.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        parentId: row.parentId,
        name: row.name,
        nameAlt: row.nameAlt,
        sortOrder: row.sortOrder,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'product': {
      const row = await tx.product.findFirst({
        where: { id: entityId, organizationId },
        include: { images: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } } },
      });
      if (!row) return null;
      return {
        id: row.id,
        categoryId: row.categoryId,
        name: row.name,
        nameAlt: row.nameAlt,
        description: row.description,
        taxRateId: row.taxRateId,
        trackStock: row.trackStock,
        isActive: row.isActive,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
        images: row.images.map((img) => ({
          id: img.id,
          sha256: img.sha256,
          contentType: img.contentType,
          width: img.width,
          height: img.height,
          sortOrder: img.sortOrder,
        })),
      };
    }
    case 'product_variant': {
      const row = await tx.productVariant.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        productId: row.productId,
        name: row.name,
        sku: row.sku,
        baseUnitId: row.baseUnitId,
        standardCost: bigIntToNullableNumber(row.standardCost),
        lowStockThresholdMilli:
          row.lowStockThreshold !== null ? decimalToMilli(row.lowStockThreshold) : null,
        isDefault: row.isDefault,
        isActive: row.isActive,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'product_unit': {
      const row = await tx.productUnit.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        variantId: row.variantId,
        unitId: row.unitId,
        factorMilli: decimalToMilli(row.factor),
        isBase: row.isBase,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'product_barcode': {
      const row = await tx.productBarcode.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        variantId: row.variantId,
        productUnitId: row.productUnitId,
        code: row.code,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'product_price': {
      const row = await tx.productPrice.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        variantId: row.variantId,
        productUnitId: row.productUnitId,
        priceType: row.priceType,
        branchId: row.branchId,
        amount: bigIntToNumber(row.amount),
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'customer': {
      const row = await tx.customer.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        phone: row.phone,
        note: row.note,
        creditLimit: bigIntToNullableNumber(row.creditLimit),
        balance: bigIntToNumber(row.balance),
        serverBalance: bigIntToNumber(row.balance),
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'customer_address': {
      const row = await tx.customerAddress.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        customerId: row.customerId,
        label: row.label,
        address: row.address,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'customer_transaction': {
      const row = await tx.customerTransaction.findFirst({
        where: { id: entityId, organizationId },
      });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        customerId: row.customerId,
        type: row.type,
        amount: bigIntToNumber(row.amount),
        refType: row.refType,
        refId: row.refId,
        reason: row.reason,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'customer_payment': {
      const row = await tx.customerPayment.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        customerId: row.customerId,
        method: row.method,
        amount: bigIntToNumber(row.amount),
        verificationStatus: row.verificationStatus,
        reference: row.reference,
        cashSessionId: row.cashSessionId,
        note: row.note,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'supplier': {
      const row = await tx.supplier.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        phone: row.phone,
        note: row.note,
        balance: bigIntToNumber(row.balance),
        serverBalance: bigIntToNumber(row.balance),
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      };
    }
    case 'supplier_transaction': {
      const row = await tx.supplierTransaction.findFirst({
        where: { id: entityId, organizationId },
      });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        supplierId: row.supplierId,
        type: row.type,
        amount: bigIntToNumber(row.amount),
        refType: row.refType,
        refId: row.refId,
        reason: row.reason,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'supplier_payment': {
      const row = await tx.supplierPayment.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        supplierId: row.supplierId,
        method: row.method,
        amount: bigIntToNumber(row.amount),
        reference: row.reference,
        cashSessionId: row.cashSessionId,
        note: row.note,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'inventory': {
      const row = await tx.inventory.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        variantId: row.variantId,
        qtyMilli: decimalToMilli(row.quantity),
        serverQtyMilli: decimalToMilli(row.quantity),
        averageCostE4: decimalToE4(row.averageCost),
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    case 'inventory_movement': {
      const row = await tx.inventoryMovement.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        variantId: row.variantId,
        qtyMilli: decimalToMilli(row.quantity),
        type: row.type,
        unitCostE4: decimalToE4(row.unitCost),
        refType: row.refType,
        refId: row.refId,
        reason: row.reason,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'sale': {
      const row = await tx.sale.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        deviceId: row.deviceId,
        createdBy: row.createdBy,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
        receiptNumber: row.receiptNumber,
        customerId: row.customerId,
        cashSessionId: row.cashSessionId,
        priceType: row.priceType,
        currencyCode: row.currencyCode,
        currencyExponent: row.currencyExponent,
        subtotal: bigIntToNumber(row.subtotal),
        lineDiscountTotal: bigIntToNumber(row.lineDiscountTotal),
        orderDiscountTotal: bigIntToNumber(row.orderDiscountTotal),
        taxTotal: bigIntToNumber(row.taxTotal),
        taxAdded: bigIntToNumber(row.taxAdded),
        roundingAmount: bigIntToNumber(row.roundingAmount),
        total: bigIntToNumber(row.total),
        paidTotal: bigIntToNumber(row.paidTotal),
        creditAmount: bigIntToNumber(row.creditAmount),
        receiptSnapshot: row.receiptSnapshot,
        note: row.note,
        returnStatus: row.returnStatus,
        lastSeq: bigIntToNumber(row.lastSeq),
      };
    }
    case 'sale_item': {
      const row = await tx.saleItem.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        saleId: row.saleId,
        lineNo: row.lineNo,
        variantId: row.variantId,
        productUnitId: row.productUnitId,
        productName: row.productName,
        variantName: row.variantName,
        sku: row.sku,
        barcode: row.barcode,
        unitName: row.unitName,
        unitFactorMilli: decimalToMilli(row.unitFactor),
        qtyMilli: decimalToMilli(row.quantity),
        unitPrice: bigIntToNumber(row.unitPrice),
        unitCostE4: decimalToE4(row.unitCost),
        grossAmount: bigIntToNumber(row.grossAmount),
        discountAmount: bigIntToNumber(row.discountAmount),
        orderDiscountShare: bigIntToNumber(row.orderDiscountShare),
        taxRateBp: row.taxRateBp,
        taxInclusive: row.taxInclusive,
        taxAmount: bigIntToNumber(row.taxAmount),
        netTotal: bigIntToNumber(row.netTotal),
      };
    }
    case 'sale_payment': {
      const row = await tx.salePayment.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        saleId: row.saleId,
        method: row.method,
        amount: bigIntToNumber(row.amount),
        tendered: bigIntToNullableNumber(row.tendered),
        changeGiven: bigIntToNullableNumber(row.changeGiven),
        verificationStatus: row.verificationStatus,
        reference: row.reference,
      };
    }
    case 'sale_return': {
      const row = await tx.saleReturn.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        originalSaleId: row.originalSaleId,
        returnNumber: row.returnNumber,
        reasonCode: row.reasonCode,
        note: row.note,
        total: bigIntToNumber(row.total),
        creditReduction: bigIntToNumber(row.creditReduction),
        refundTotal: bigIntToNumber(row.refundTotal),
        cashSessionId: row.cashSessionId,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'sale_return_item': {
      const row = await tx.saleReturnItem.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        saleReturnId: row.saleReturnId,
        saleItemId: row.saleItemId,
        qtyMilli: decimalToMilli(row.quantity),
        amount: bigIntToNumber(row.amount),
        taxAmount: bigIntToNumber(row.taxAmount),
        restock: row.restock,
      };
    }
    case 'refund': {
      const row = await tx.refund.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        saleReturnId: row.saleReturnId,
        method: row.method,
        amount: bigIntToNumber(row.amount),
        verificationStatus: row.verificationStatus,
        reference: row.reference,
        cashSessionId: row.cashSessionId,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'purchase': {
      const row = await tx.purchase.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        supplierId: row.supplierId,
        purchaseNumber: row.purchaseNumber,
        status: row.status,
        orderedAt: row.orderedAt?.toISOString() ?? null,
        total: bigIntToNumber(row.total),
        note: row.note,
        cancelReason: row.cancelReason,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
      };
    }
    case 'purchase_item': {
      const row = await tx.purchaseItem.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        purchaseId: row.purchaseId,
        variantId: row.variantId,
        productUnitId: row.productUnitId,
        unitFactorMilli: decimalToMilli(row.unitFactor),
        orderedQuantityMilli: decimalToMilli(row.orderedQuantity),
        receivedQuantityMilli: decimalToMilli(row.receivedQuantity),
        unitCost: bigIntToNumber(row.unitCost),
        lineTotal: bigIntToNumber(row.lineTotal),
      };
    }
    case 'expense_category': {
      const row = await tx.expenseCategory.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        nameAlt: row.nameAlt,
        isActive: row.isActive,
        version: row.version,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
      };
    }
    case 'expense': {
      const row = await tx.expense.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        categoryId: row.categoryId,
        amount: bigIntToNumber(row.amount),
        method: row.method,
        note: row.note,
        cashSessionId: row.cashSessionId,
        voidedAt: row.voidedAt?.toISOString() ?? null,
        voidedBy: row.voidedBy,
        voidReason: row.voidReason,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'cash_session': {
      const row = await tx.cashSession.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        deviceId: row.deviceId,
        status: row.status,
        openingFloat: bigIntToNumber(row.openingFloat),
        closedAt: row.closedAt?.toISOString() ?? null,
        closedBy: row.closedBy,
        expectedAmount: bigIntToNullableNumber(row.expectedAmount),
        countedAmount: bigIntToNullableNumber(row.countedAmount),
        difference: bigIntToNullableNumber(row.difference),
        note: row.note,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        lastSeq: bigIntToNumber(row.lastSeq),
        opId: row.opId,
      };
    }
    case 'cash_movement': {
      const row = await tx.cashMovement.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        cashSessionId: row.cashSessionId,
        type: row.type,
        amount: bigIntToNumber(row.amount),
        refType: row.refType,
        refId: row.refId,
        note: row.note,
        occurredAt: row.occurredAt.toISOString(),
        businessDate: isoDateOnly(row.businessDate),
        opId: row.opId,
      };
    }
    case 'sync_conflict': {
      const row = await tx.syncConflict.findFirst({ where: { id: entityId, organizationId } });
      if (!row) return null;
      return {
        id: row.id,
        branchId: row.branchId,
        opId: row.opId,
        deviceId: row.deviceId,
        type: row.type,
        severity: row.severity,
        entityType: row.entityType,
        entityId: row.entityId,
        details: row.details,
        status: row.status,
        resolution: row.resolution,
        resolvedBy: row.resolvedBy,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
        lastSeq: bigIntToNullableNumber(row.lastSeq),
        createdAt: row.createdAt.toISOString(),
      };
    }
    default:
      return null;
  }
}
