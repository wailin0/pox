import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { PermissionsGuard, UserAuthGuard } from '../auth/user-auth.guard.js';
import {
  ClientIp,
  CurrentAuth,
  IdempotencyKey,
  RequirePermissions,
} from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { parseListQuery } from '../common/pagination.js';
import { parseUuid, parseWith } from '../common/zod.js';
import { CatalogService, type ProductCreateDto } from './catalog.service.js';

const categoryCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    nameAlt: z.string().max(200).nullable().optional(),
    parentId: z.string().uuid().nullable().optional(),
    sortOrder: z.number().int().safe().optional(),
  })
  .strict();

const categoryPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: z.string().min(1).max(200).optional(),
    nameAlt: z.string().max(200).nullable().optional(),
    parentId: z.string().uuid().nullable().optional(),
    sortOrder: z.number().int().safe().optional(),
  })
  .strict();

const productCreateSchema = z
  .object({
    id: z.string().uuid().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    name: z.string().min(1).max(200),
    nameAlt: z.string().max(200).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    taxRateId: z.string().uuid().nullable().optional(),
    trackStock: z.boolean().optional(),
    isActive: z.boolean().optional(),
    variants: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            name: z.string().min(1).max(200),
            sku: z.string().max(100).nullable().optional(),
            baseUnitId: z.string().uuid(),
            standardCost: z.number().int().nonnegative().nullable().optional(),
            lowStockThresholdMilli: z.number().int().nonnegative().nullable().optional(),
            isDefault: z.boolean().optional(),
            isActive: z.boolean().optional(),
            units: z
              .array(
                z
                  .object({
                    id: z.string().uuid().optional(),
                    unitId: z.string().uuid(),
                    factorMilli: z.number().int().positive(),
                    isBase: z.boolean(),
                  })
                  .strict(),
              )
              .min(1),
            barcodes: z
              .array(
                z
                  .object({
                    id: z.string().uuid().optional(),
                    productUnitId: z.string().uuid().nullable().optional(),
                    code: z.string().min(1).max(100),
                  })
                  .strict(),
              )
              .optional(),
            prices: z
              .array(
                z
                  .object({
                    id: z.string().uuid().optional(),
                    productUnitId: z.string().uuid().optional(),
                    priceType: z.enum(['RETAIL', 'WHOLESALE']),
                    branchId: z.string().uuid().nullable().optional(),
                    amount: z.number().int().nonnegative(),
                  })
                  .strict(),
              )
              .optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const productPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: z.string().min(1).max(200).optional(),
    nameAlt: z.string().max(200).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    taxRateId: z.string().uuid().nullable().optional(),
    trackStock: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const setPricesSchema = z.array(
  z
    .object({
      productUnitId: z.string().uuid(),
      priceType: z.enum(['RETAIL', 'WHOLESALE']),
      branchId: z.string().uuid().nullable(),
      amount: z.number().int().nonnegative(),
    })
    .strict(),
);

const imageUploadUrlSchema = z
  .object({
    contentType: z.string().min(1).max(100),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().positive(),
    actorMemberId: z.string().uuid().optional(),
  })
  .strict();

const imageAttachSchema = z
  .object({
    objectKey: z.string().min(1).max(500),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    sortOrder: z.number().int().nonnegative().optional(),
    actorMemberId: z.string().uuid().optional(),
  })
  .strict();

@Controller()
@UseGuards(UserAuthGuard, PermissionsGuard)
export class CatalogController {
  constructor(
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  @Get('categories')
  async listCategories(@CurrentAuth() auth: AuthContext, @Query() query: unknown) {
    return this.catalog.listCategories(auth, parseListQuery(query));
  }

  @Post('categories')
  @RequirePermissions('product.manage')
  async createCategory(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.catalog.createCategory(auth, parseWith(categoryCreateSchema, body), ip);
  }

  @Patch('categories/:id')
  @RequirePermissions('product.manage')
  async updateCategory(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.catalog.updateCategory(
      auth,
      parseUuid(rawId, 'id'),
      parseWith(categoryPatchSchema, body),
      ip,
    );
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @RequirePermissions('product.manage')
  async deleteCategory(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.catalog.deleteCategory(auth, parseUuid(rawId, 'id'), ip);
  }

  @Get('products')
  async listProducts(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const listQuery = parseListQuery(query);
    const q = typeof query.q === 'string' ? query.q : undefined;
    const categoryId =
      typeof query.categoryId === 'string' && query.categoryId
        ? parseUuid(query.categoryId, 'categoryId')
        : undefined;
    const active = query.active === 'true' ? true : query.active === 'false' ? false : undefined;
    return this.catalog.listProducts(auth, { ...listQuery, q, categoryId, active });
  }

  @Get('products/:id')
  async getProduct(@CurrentAuth() auth: AuthContext, @Param('id') rawId: string) {
    return this.catalog.getProduct(auth, parseUuid(rawId, 'id'));
  }

  @Post('products')
  @HttpCode(201)
  @RequirePermissions('product.manage')
  async createProduct(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @IdempotencyKey() key: string | undefined,
    @ClientIp() ip: string,
  ) {
    const input = parseWith(productCreateSchema, body) as ProductCreateDto;
    const result = await this.idempotency.run(
      `product.create:${auth.organizationId}`,
      key,
      input,
      async () => ({
        status: 201,
        body: await this.catalog.createProduct(auth, input, ip),
      }),
    );
    return result.body;
  }

  @Patch('products/:id')
  @RequirePermissions('product.manage')
  async updateProduct(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.catalog.updateProduct(
      auth,
      parseUuid(rawId, 'id'),
      parseWith(productPatchSchema, body),
      ip,
    );
  }

  @Delete('products/:id')
  @HttpCode(204)
  @RequirePermissions('product.manage')
  async deleteProduct(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.catalog.deleteProduct(auth, parseUuid(rawId, 'id'), ip);
  }

  @Put('variants/:id/prices')
  async setPrices(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
    @ClientIp() ip: string,
  ) {
    return this.catalog.setVariantPrices(
      auth,
      parseUuid(rawId, 'id'),
      parseWith(setPricesSchema, body),
      ip,
    );
  }

  @Delete('variants/:id')
  @HttpCode(204)
  @RequirePermissions('product.manage')
  async deleteVariant(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.catalog.deleteVariant(auth, parseUuid(rawId, 'id'), ip);
  }

  @Post('products/:id/images/upload-url')
  @HttpCode(200)
  @RequirePermissions('product.manage')
  async requestImageUploadUrl(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
  ) {
    const input = parseWith(imageUploadUrlSchema, body);
    return this.catalog.requestImageUploadUrl(auth.organizationId, parseUuid(rawId, 'id'), input);
  }

  @Post('products/:id/images')
  @HttpCode(201)
  @RequirePermissions('product.manage')
  async attachImage(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Body() body: unknown,
  ) {
    const input = parseWith(imageAttachSchema, body);
    return this.catalog.attachImage(
      auth.organizationId,
      auth.memberId,
      parseUuid(rawId, 'id'),
      input,
    );
  }

  @Delete('products/:id/images/:imageId')
  @HttpCode(204)
  @RequirePermissions('product.manage')
  async deleteImage(
    @CurrentAuth() auth: AuthContext,
    @Param('id') rawId: string,
    @Param('imageId') rawImageId: string,
    @ClientIp() ip: string,
  ): Promise<void> {
    await this.catalog.deleteImage(
      auth,
      parseUuid(rawId, 'id'),
      parseUuid(rawImageId, 'imageId'),
      ip,
    );
  }
}
