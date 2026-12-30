import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { priceSetPermissionFor } from '@pos/domain';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeRecorder } from '../change/change-recorder.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  bigIntToNullableNumber,
  bigIntToNumber,
  decimalToMilli,
  milliToDecimal,
} from '../sync/sync.types.js';

const PRODUCT_INCLUDE = {
  images: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } },
  variants: {
    where: { deletedAt: null },
    orderBy: { createdAt: 'asc' },
    include: {
      units: { where: { deletedAt: null } },
      barcodes: { where: { deletedAt: null } },
      prices: { where: { deletedAt: null } },
    },
  },
} satisfies Prisma.ProductInclude;

type ProductAggregate = Prisma.ProductGetPayload<{ include: typeof PRODUCT_INCLUDE }>;

function serializeProduct(p: ProductAggregate) {
  return {
    id: p.id,
    categoryId: p.categoryId,
    name: p.name,
    nameAlt: p.nameAlt,
    description: p.description,
    taxRateId: p.taxRateId,
    trackStock: p.trackStock,
    isActive: p.isActive,
    version: p.version,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    images: p.images.map((i) => ({
      id: i.id,
      sha256: i.sha256,
      contentType: i.contentType,
      width: i.width,
      height: i.height,
      sortOrder: i.sortOrder,
    })),
    variants: p.variants.map((v) => ({
      id: v.id,
      productId: v.productId,
      name: v.name,
      sku: v.sku,
      baseUnitId: v.baseUnitId,
      standardCost: bigIntToNullableNumber(v.standardCost),
      lowStockThresholdMilli:
        v.lowStockThreshold !== null ? decimalToMilli(v.lowStockThreshold) : null,
      isDefault: v.isDefault,
      isActive: v.isActive,
      version: v.version,
      units: v.units.map((u) => ({
        id: u.id,
        unitId: u.unitId,
        factorMilli: decimalToMilli(u.factor),
        isBase: u.isBase,
      })),
      barcodes: v.barcodes.map((b) => ({
        id: b.id,
        productUnitId: b.productUnitId,
        code: b.code,
      })),
      prices: v.prices.map((pr) => ({
        id: pr.id,
        productUnitId: pr.productUnitId,
        priceType: pr.priceType,
        branchId: pr.branchId,
        amount: bigIntToNumber(pr.amount),
      })),
    })),
  };
}

function serializeCategory(c: {
  id: string;
  parentId: string | null;
  name: string;
  nameAlt: string | null;
  sortOrder: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: c.id,
    parentId: c.parentId,
    name: c.name,
    nameAlt: c.nameAlt,
    sortOrder: c.sortOrder,
    version: c.version,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export interface ProductCreateDto {
  id?: string | undefined;
  categoryId?: string | null | undefined;
  name: string;
  nameAlt?: string | null | undefined;
  description?: string | null | undefined;
  taxRateId?: string | null | undefined;
  trackStock?: boolean | undefined;
  isActive?: boolean | undefined;
  variants: Array<{
    id?: string | undefined;
    name: string;
    sku?: string | null | undefined;
    baseUnitId: string;
    standardCost?: number | null | undefined;
    lowStockThresholdMilli?: number | null | undefined;
    isDefault?: boolean | undefined;
    isActive?: boolean | undefined;
    units: Array<{ id?: string | undefined; unitId: string; factorMilli: number; isBase: boolean }>;
    barcodes?:
      | Array<{ id?: string | undefined; productUnitId?: string | null | undefined; code: string }>
      | undefined;
    prices?:
      | Array<{
          id?: string | undefined;
          productUnitId?: string | undefined;
          priceType: 'RETAIL' | 'WHOLESALE';
          branchId?: string | null | undefined;
          amount: number;
        }>
      | undefined;
  }>;
}

@Injectable()
export class CatalogService {
  // Tracks issued upload keys for ADR-38 validation (in-memory for dev/test; S3 adapter in prod).
  private readonly issuedUploads = new Map<
    string,
    {
      organizationId: string;
      productId: string;
      contentType: string;
      sha256: string;
      size: number;
      expiresAt: number;
    }
  >();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChangeRecorder) private readonly changes: ChangeRecorder,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  // -------------------------------------------------------------------------
  // Categories
  // -------------------------------------------------------------------------

  async listCategories(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.productCategory.findMany({
        where: { organizationId: auth.organizationId, deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      });
      const page = paginate(rows, query);
      return { items: page.items.map(serializeCategory), nextCursor: page.nextCursor };
    });
  }

  async createCategory(
    auth: AuthContext,
    input: {
      name: string;
      nameAlt?: string | null | undefined;
      parentId?: string | null | undefined;
      sortOrder?: number | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      if (input.parentId) {
        const parent = await tx.productCategory.findFirst({
          where: { id: input.parentId, organizationId: auth.organizationId, deletedAt: null },
          select: { id: true },
        });
        if (!parent) throw validationFailed([{ path: 'parentId', code: 'invalid_reference' }]);
      }
      const id = uuidv7();
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const row = await tx.productCategory.create({
        data: {
          id,
          organizationId: auth.organizationId,
          name: input.name,
          nameAlt: input.nameAlt ?? null,
          parentId: input.parentId ?? null,
          sortOrder: input.sortOrder ?? 0,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'product_category', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'category.create',
        entityType: 'product_category',
        entityId: id,
        after: { name: row.name },
        ip,
      });
      return serializeCategory(row);
    });
  }

  async updateCategory(
    auth: AuthContext,
    id: string,
    input: {
      version: number;
      name?: string | undefined;
      nameAlt?: string | null | undefined;
      parentId?: string | null | undefined;
      sortOrder?: number | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.productCategory.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Category not found');
      if (before.version !== input.version) throw conflict('VERSION_CONFLICT');

      if (input.parentId !== undefined && input.parentId !== null) {
        let cur: string | null = input.parentId;
        const visited = new Set<string>([id]);
        while (cur) {
          if (visited.has(cur))
            throw conflict('CATEGORY_CYCLE', 'Category cannot be its own ancestor');
          visited.add(cur);
          const p: { parentId: string | null } | null = await tx.productCategory.findFirst({
            where: { id: cur, organizationId: auth.organizationId, deletedAt: null },
            select: { parentId: true },
          });
          if (!p) throw validationFailed([{ path: 'parentId', code: 'invalid_reference' }]);
          cur = p.parentId;
        }
      }

      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const after = await tx.productCategory.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.nameAlt !== undefined ? { nameAlt: input.nameAlt } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'product_category', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'category.update',
        entityType: 'product_category',
        entityId: id,
        ip,
      });
      return serializeCategory(after);
    });
  }

  async deleteCategory(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const row = await tx.productCategory.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!row) throw notFound('Category not found');
      if (row.deletedAt !== null) return;
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.productCategory.update({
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
        { entityType: 'product_category', entityId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'category.delete',
        entityType: 'product_category',
        entityId: id,
        ip,
      });
    });
  }

  // -------------------------------------------------------------------------
  // Products & Variants
  // -------------------------------------------------------------------------

  async listProducts(
    auth: AuthContext,
    query: ListQuery & {
      q?: string | undefined;
      categoryId?: string | undefined;
      active?: boolean | undefined;
    },
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const q = query.q?.trim();
      const rows = await tx.product.findMany({
        where: {
          organizationId: auth.organizationId,
          deletedAt: null,
          ...(query.categoryId ? { categoryId: query.categoryId } : {}),
          ...(query.active !== undefined ? { isActive: query.active } : {}),
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { nameAlt: { contains: q, mode: 'insensitive' } },
                  {
                    variants: {
                      some: { sku: { contains: q, mode: 'insensitive' }, deletedAt: null },
                    },
                  },
                  {
                    variants: {
                      some: {
                        barcodes: {
                          some: { code: { contains: q, mode: 'insensitive' }, deletedAt: null },
                        },
                      },
                    },
                  },
                ],
              }
            : {}),
        },
        include: PRODUCT_INCLUDE,
        orderBy: { id: 'asc' },
      });
      const page = paginate(rows, query);
      return { items: page.items.map(serializeProduct), nextCursor: page.nextCursor };
    });
  }

  async getProduct(auth: AuthContext, id: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const row = await tx.product.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
        include: PRODUCT_INCLUDE,
      });
      if (!row) throw notFound('Product not found');
      return serializeProduct(row);
    });
  }

  async createProduct(auth: AuthContext, input: ProductCreateDto, ip: string) {
    if (input.variants.length === 0) {
      throw validationFailed([
        { path: 'variants', code: 'min_length', message: 'At least one variant required' },
      ]);
    }
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const count = await tx.product.count({
        where: { organizationId: auth.organizationId, deletedAt: null },
      });
      await this.entitlements.requireLimit(
        tx,
        auth.organizationId,
        'products.max',
        count,
        'LIMIT_REACHED',
      );

      const warnings: Array<{ code: string; value: string }> = [];
      const productId = input.id ?? uuidv7();
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const changeEntries: Array<{
        entityType: string;
        entityId: string;
        branchId?: string | null;
        action: 'UPSERT';
      }> = [];

      await tx.product.create({
        data: {
          id: productId,
          organizationId: auth.organizationId,
          categoryId: input.categoryId ?? null,
          name: input.name,
          nameAlt: input.nameAlt ?? null,
          description: input.description ?? null,
          taxRateId: input.taxRateId ?? null,
          trackStock: input.trackStock ?? true,
          isActive: input.isActive ?? true,
          version: 1,
          createdBy: auth.memberId,
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      changeEntries.push({ entityType: 'product', entityId: productId, action: 'UPSERT' });

      for (const [idx, v] of input.variants.entries()) {
        const baseUnits = v.units.filter((u) => u.isBase);
        if (baseUnits.length !== 1) {
          throw validationFailed([
            {
              path: `variants.${idx}.units`,
              code: 'custom',
              message: 'Exactly one base unit required',
            },
          ]);
        }
        const variantId = v.id ?? uuidv7();
        if (v.sku) {
          const dupSku = await tx.productVariant.findFirst({
            where: { organizationId: auth.organizationId, sku: v.sku, deletedAt: null },
            select: { id: true },
          });
          if (dupSku) warnings.push({ code: 'DUPLICATE_SKU', value: v.sku });
        }
        await tx.productVariant.create({
          data: {
            id: variantId,
            organizationId: auth.organizationId,
            productId,
            name: v.name,
            sku: v.sku ?? null,
            baseUnitId: v.baseUnitId,
            standardCost:
              v.standardCost !== undefined && v.standardCost !== null
                ? BigInt(v.standardCost)
                : null,
            lowStockThreshold:
              v.lowStockThresholdMilli !== undefined && v.lowStockThresholdMilli !== null
                ? milliToDecimal(v.lowStockThresholdMilli)
                : null,
            isDefault: v.isDefault ?? idx === 0,
            isActive: v.isActive ?? true,
            version: 1,
            createdBy: auth.memberId,
            updatedBy: auth.memberId,
            updatedAt: now,
            lastSeq: seq,
          },
        });
        changeEntries.push({
          entityType: 'product_variant',
          entityId: variantId,
          action: 'UPSERT',
        });

        let baseProductUnitId = '';
        for (const u of v.units) {
          const puId = u.id ?? uuidv7();
          if (u.isBase) baseProductUnitId = puId;
          await tx.productUnit.create({
            data: {
              id: puId,
              organizationId: auth.organizationId,
              variantId,
              unitId: u.unitId,
              factor: milliToDecimal(u.factorMilli),
              isBase: u.isBase,
              version: 1,
              createdBy: auth.memberId,
              updatedBy: auth.memberId,
              updatedAt: now,
              lastSeq: seq,
            },
          });
          changeEntries.push({ entityType: 'product_unit', entityId: puId, action: 'UPSERT' });
        }

        for (const b of v.barcodes ?? []) {
          const dupBc = await tx.productBarcode.findFirst({
            where: { organizationId: auth.organizationId, code: b.code, deletedAt: null },
            select: { id: true },
          });
          if (dupBc) warnings.push({ code: 'DUPLICATE_BARCODE', value: b.code });
          const bcId = b.id ?? uuidv7();
          await tx.productBarcode.create({
            data: {
              id: bcId,
              organizationId: auth.organizationId,
              variantId,
              productUnitId: b.productUnitId ?? null,
              code: b.code,
              version: 1,
              createdBy: auth.memberId,
              updatedBy: auth.memberId,
              updatedAt: now,
              lastSeq: seq,
            },
          });
          changeEntries.push({ entityType: 'product_barcode', entityId: bcId, action: 'UPSERT' });
        }

        for (const pr of v.prices ?? []) {
          const reqPerm = priceSetPermissionFor({
            priceType: pr.priceType,
            hasExistingTargetPrice: false,
            hasBaseRetailPrice: false,
          });
          if (!auth.permissions.has(reqPerm)) {
            throw forbidden(`Missing ${reqPerm} permission`);
          }
          const prId = pr.id ?? uuidv7();
          await tx.productPrice.create({
            data: {
              id: prId,
              organizationId: auth.organizationId,
              variantId,
              productUnitId: pr.productUnitId ?? baseProductUnitId,
              priceType: pr.priceType,
              branchId: pr.branchId ?? null,
              amount: BigInt(pr.amount),
              version: 1,
              createdBy: auth.memberId,
              updatedBy: auth.memberId,
              updatedAt: now,
              lastSeq: seq,
            },
          });
          changeEntries.push({
            entityType: 'product_price',
            entityId: prId,
            branchId: pr.branchId ?? null,
            action: 'UPSERT',
          });
        }
      }

      await this.changes.record(tx, auth.organizationId, seq, changeEntries);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'product.create',
        entityType: 'product',
        entityId: productId,
        after: { name: input.name },
        ip,
      });
      const created = await tx.product.findUniqueOrThrow({
        where: { id: productId },
        include: PRODUCT_INCLUDE,
      });
      return { ...serializeProduct(created), warnings };
    });
  }

  async updateProduct(
    auth: AuthContext,
    id: string,
    input: {
      version: number;
      name?: string | undefined;
      nameAlt?: string | null | undefined;
      description?: string | null | undefined;
      categoryId?: string | null | undefined;
      taxRateId?: string | null | undefined;
      trackStock?: boolean | undefined;
      isActive?: boolean | undefined;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const before = await tx.product.findFirst({
        where: { id, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!before) throw notFound('Product not found');
      if (before.version !== input.version) throw conflict('VERSION_CONFLICT');
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const after = await tx.product.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.nameAlt !== undefined ? { nameAlt: input.nameAlt } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.taxRateId !== undefined ? { taxRateId: input.taxRateId } : {}),
          ...(input.trackStock !== undefined ? { trackStock: input.trackStock } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
        include: PRODUCT_INCLUDE,
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'product', entityId: id, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'product.update',
        entityType: 'product',
        entityId: id,
        ip,
      });
      return serializeProduct(after);
    });
  }

  async deleteProduct(auth: AuthContext, id: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const row = await tx.product.findFirst({
        where: { id, organizationId: auth.organizationId },
      });
      if (!row) throw notFound('Product not found');
      if (row.deletedAt !== null) return;
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.product.update({
        where: { id },
        data: {
          deletedAt: now,
          isActive: false,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'product', entityId: id, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'product.delete',
        entityType: 'product',
        entityId: id,
        ip,
      });
    });
  }

  async setVariantPrices(
    auth: AuthContext,
    variantId: string,
    items: Array<{
      productUnitId: string;
      priceType: 'RETAIL' | 'WHOLESALE';
      branchId: string | null;
      amount: number;
    }>,
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!variant) throw notFound('Variant not found');

      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      const changes: Array<{
        entityType: string;
        entityId: string;
        branchId?: string | null;
        action: 'UPSERT';
      }> = [];
      const saved = [];

      for (const item of items) {
        const existing = await tx.productPrice.findFirst({
          where: {
            organizationId: auth.organizationId,
            variantId,
            productUnitId: item.productUnitId,
            priceType: item.priceType,
            branchId: item.branchId,
            deletedAt: null,
          },
        });
        const baseRetail =
          item.priceType === 'RETAIL' && item.branchId !== null
            ? await tx.productPrice.findFirst({
                where: {
                  organizationId: auth.organizationId,
                  variantId,
                  productUnitId: item.productUnitId,
                  priceType: 'RETAIL',
                  branchId: null,
                  deletedAt: null,
                },
              })
            : null;
        const perm = priceSetPermissionFor({
          priceType: item.priceType,
          hasExistingTargetPrice: existing !== null,
          hasBaseRetailPrice: baseRetail !== null,
        });
        if (!auth.permissions.has(perm)) throw forbidden(`Missing ${perm} permission`);

        const row = existing
          ? await tx.productPrice.update({
              where: { id: existing.id },
              data: {
                amount: BigInt(item.amount),
                version: { increment: 1 },
                updatedBy: auth.memberId,
                updatedAt: now,
                lastSeq: seq,
              },
            })
          : await tx.productPrice.create({
              data: {
                id: uuidv7(),
                organizationId: auth.organizationId,
                variantId,
                productUnitId: item.productUnitId,
                priceType: item.priceType,
                branchId: item.branchId,
                amount: BigInt(item.amount),
                version: 1,
                createdBy: auth.memberId,
                updatedBy: auth.memberId,
                updatedAt: now,
                lastSeq: seq,
              },
            });
        changes.push({
          entityType: 'product_price',
          entityId: row.id,
          branchId: row.branchId,
          action: 'UPSERT',
        });
        saved.push({
          id: row.id,
          variantId: row.variantId,
          productUnitId: row.productUnitId,
          priceType: row.priceType,
          branchId: row.branchId,
          amount: bigIntToNumber(row.amount),
          version: row.version,
        });
      }

      await this.changes.record(tx, auth.organizationId, seq, changes);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'product.price_set',
        entityType: 'product_variant',
        entityId: variantId,
        after: { count: saved.length },
        ip,
      });
      return { items: saved };
    });
  }

  async deleteVariant(auth: AuthContext, variantId: string, ip: string): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!variant) throw notFound('Variant not found');
      const siblingCount = await tx.productVariant.count({
        where: {
          organizationId: auth.organizationId,
          productId: variant.productId,
          deletedAt: null,
        },
      });
      if (siblingCount <= 1) {
        throw conflict('LAST_VARIANT', 'A product must keep at least one active variant');
      }
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.productVariant.update({
        where: { id: variantId },
        data: {
          deletedAt: now,
          isActive: false,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'product_variant', entityId: variantId, action: 'DELETE' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'variant.delete',
        entityType: 'product_variant',
        entityId: variantId,
        ip,
      });
    });
  }

  // -------------------------------------------------------------------------
  // Images (ADR-38)
  // -------------------------------------------------------------------------

  async requestImageUploadUrl(
    organizationId: string,
    productId: string,
    input: { contentType: string; sha256: string; size: number },
  ) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(input.contentType)) {
      throw validationFailed([{ path: 'contentType', code: 'invalid_type' }]);
    }
    if (input.size <= 0 || input.size > 2 * 1024 * 1024) {
      throw validationFailed([{ path: 'size', code: 'too_big', message: 'Max 2 MB' }]);
    }
    return this.prisma.tenant(organizationId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: productId, organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!product) throw notFound('Product not found');
      const count = await tx.productImage.count({
        where: { organizationId, productId, deletedAt: null },
      });
      if (count >= 5) throw conflict('IMAGE_LIMIT', 'Maximum 5 images per product');
      const ext = input.contentType.split('/')[1] ?? 'jpg';
      const objectKey = `org/${organizationId}/product/${productId}/${input.sha256}.${ext}`;
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
      this.issuedUploads.set(objectKey, {
        organizationId,
        productId,
        contentType: input.contentType,
        sha256: input.sha256,
        size: input.size,
        expiresAt: expiresAt.getTime(),
      });
      return {
        url: `/v1/uploads/${encodeURIComponent(objectKey)}`,
        objectKey,
        expiresAt: expiresAt.toISOString(),
      };
    });
  }

  async attachImage(
    organizationId: string,
    actorMemberId: string,
    productId: string,
    input: {
      objectKey: string;
      sha256: string;
      width: number;
      height: number;
      sortOrder?: number | undefined;
    },
  ) {
    const expectedPrefix = `org/${organizationId}/product/${productId}/`;
    if (!input.objectKey.startsWith(expectedPrefix)) {
      throw validationFailed([
        { path: 'objectKey', code: 'UPLOAD_INVALID', message: 'Invalid object key prefix' },
      ]);
    }
    const issued = this.issuedUploads.get(input.objectKey);
    if (issued && issued.sha256 !== input.sha256) {
      throw validationFailed([
        { path: 'sha256', code: 'UPLOAD_INVALID', message: 'SHA-256 mismatch' },
      ]);
    }
    return this.prisma.tenant(organizationId, async (tx) => {
      await this.changes.lockHead(tx, organizationId);
      const product = await tx.product.findFirst({
        where: { id: productId, organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!product) throw notFound('Product not found');

      // Idempotent on (productId, sha256) (ADR-38, Scenario AR).
      const existing = await tx.productImage.findFirst({
        where: { organizationId, productId, sha256: input.sha256, deletedAt: null },
      });
      if (existing) {
        return {
          id: existing.id,
          sha256: existing.sha256,
          contentType: existing.contentType,
          width: existing.width,
          height: existing.height,
          sortOrder: existing.sortOrder,
        };
      }
      const count = await tx.productImage.count({
        where: { organizationId, productId, deletedAt: null },
      });
      if (count >= 5) throw conflict('IMAGE_LIMIT', 'Maximum 5 images per product');

      const now = new Date();
      const id = uuidv7();
      const seq = await this.changes.nextSeq(tx, organizationId);
      const row = await tx.productImage.create({
        data: {
          id,
          organizationId,
          productId,
          objectKey: input.objectKey,
          sha256: input.sha256,
          contentType: issued?.contentType ?? 'image/jpeg',
          sizeBytes: issued?.size ?? 1,
          width: input.width,
          height: input.height,
          sortOrder: input.sortOrder ?? count,
          version: 1,
          createdBy: actorMemberId,
          updatedBy: actorMemberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, organizationId, seq, [
        { entityType: 'product', entityId: productId, action: 'UPSERT' },
      ]);
      return {
        id: row.id,
        sha256: row.sha256,
        contentType: row.contentType,
        width: row.width,
        height: row.height,
        sortOrder: row.sortOrder,
      };
    });
  }

  async deleteImage(
    auth: AuthContext,
    productId: string,
    imageId: string,
    ip: string,
  ): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      await this.changes.lockHead(tx, auth.organizationId);
      const img = await tx.productImage.findFirst({
        where: { id: imageId, productId, organizationId: auth.organizationId, deletedAt: null },
      });
      if (!img) throw notFound('Product image not found');
      const now = new Date();
      const seq = await this.changes.nextSeq(tx, auth.organizationId);
      await tx.productImage.update({
        where: { id: imageId },
        data: {
          deletedAt: now,
          version: { increment: 1 },
          updatedBy: auth.memberId,
          updatedAt: now,
          lastSeq: seq,
        },
      });
      await this.changes.record(tx, auth.organizationId, seq, [
        { entityType: 'product', entityId: productId, action: 'UPSERT' },
      ]);
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'product.image_delete',
        entityType: 'product_image',
        entityId: imageId,
        ip,
      });
    });
  }
}
