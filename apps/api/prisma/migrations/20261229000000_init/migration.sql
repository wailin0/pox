-- Cloud database baseline (Phase 1). Source of truth for the model: docs/DATABASE_SCHEMA.md §2–§11.
-- Generated from prisma/schema.prisma with `prisma migrate diff`, followed by hand-written SQL for
-- CHECK constraints, partial/expression/trigram indexes, Row Level Security and app-role grants
-- (DATABASE_SCHEMA.md §12, §15; ADR-54). Do not edit a released migration; add a new one.

-- Extensions required by the schema (both are trusted extensions on PostgreSQL 13+).
CREATE EXTENSION IF NOT EXISTS "citext" WITH SCHEMA "public";
CREATE EXTENSION IF NOT EXISTS "pg_trgm" WITH SCHEMA "public";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" CITEXT,
    "phone" TEXT,
    "password_hash" TEXT,
    "name" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'my',
    "status" TEXT NOT NULL,
    "failed_login_count" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "currency_code" CHAR(3) NOT NULL DEFAULT 'MMK',
    "currency_exponent" SMALLINT NOT NULL DEFAULT 0,
    "default_locale" TEXT NOT NULL DEFAULT 'my',
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "branches" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "time_zone" TEXT NOT NULL DEFAULT 'Asia/Yangon',
    "is_active" BOOLEAN NOT NULL,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_members" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "user_id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "pin_verifier" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "permissions_version" INTEGER NOT NULL,

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "name" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "organization_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "member_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "branch_id" UUID,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_invitations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email_or_phone" TEXT NOT NULL,
    "role_id" UUID NOT NULL,
    "branch_id" UUID,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),

    CONSTRAINT "staff_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "rotated_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_challenges" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "nonce_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),

    CONSTRAINT "device_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" BYTEA NOT NULL,
    "status_code" INTEGER,
    "response" JSONB,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "organization_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "branch_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "branch_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "branch_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "device_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "public_key" JSONB NOT NULL,
    "platform" TEXT NOT NULL,
    "app_version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "registered_by" UUID NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "replaced_by_device_id" UUID,
    "last_seen_at" TIMESTAMPTZ(6),
    "access_mode" TEXT NOT NULL DEFAULT 'FULL',
    "push_only_since" TIMESTAMPTZ(6),

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_id" UUID NOT NULL,
    "token_jti" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "ip" TEXT NOT NULL,

    CONSTRAINT "device_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_authorizations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "actor_member_id" UUID NOT NULL,
    "reason" TEXT,

    CONSTRAINT "device_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_sync_states" (
    "organization_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "last_device_seq" BIGINT NOT NULL,
    "pulled_seq" BIGINT NOT NULL,
    "last_push_at" TIMESTAMPTZ(6),
    "last_pull_at" TIMESTAMPTZ(6),
    "storage_usage_bytes" BIGINT NOT NULL,
    "storage_quota_bytes" BIGINT NOT NULL,
    "pending_count" INTEGER NOT NULL,
    "rejected_count" INTEGER NOT NULL,
    "clock_offset_ms" INTEGER NOT NULL,
    "payload_version" INTEGER NOT NULL,
    "bootstrap_status" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "device_sync_states_pkey" PRIMARY KEY ("organization_id","device_id")
);

-- CreateTable
CREATE TABLE "units" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "code" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "name_my" TEXT,
    "allows_fraction" BOOLEAN NOT NULL,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_rates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "name" TEXT NOT NULL,
    "rate_bp" INTEGER NOT NULL,
    "is_inclusive" BOOLEAN NOT NULL,
    "is_active" BOOLEAN NOT NULL,

    CONSTRAINT "tax_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_categories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "name_alt" TEXT,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "product_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "category_id" UUID,
    "name" TEXT NOT NULL,
    "name_alt" TEXT,
    "description" TEXT,
    "tax_rate_id" UUID,
    "track_stock" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_images" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "product_id" UUID NOT NULL,
    "object_key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "product_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "product_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sku" TEXT,
    "base_unit_id" UUID NOT NULL,
    "standard_cost" BIGINT,
    "low_stock_threshold" DECIMAL(14,3),
    "is_default" BOOLEAN NOT NULL,
    "is_active" BOOLEAN NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_units" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "variant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "factor" DECIMAL(14,3) NOT NULL,
    "is_base" BOOLEAN NOT NULL,

    CONSTRAINT "product_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_barcodes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "variant_id" UUID NOT NULL,
    "product_unit_id" UUID,
    "code" TEXT NOT NULL,

    CONSTRAINT "product_barcodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_prices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "variant_id" UUID NOT NULL,
    "product_unit_id" UUID NOT NULL,
    "price_type" TEXT NOT NULL,
    "branch_id" UUID,
    "amount" BIGINT NOT NULL,

    CONSTRAINT "product_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "note" TEXT,
    "credit_limit" BIGINT,
    "balance" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_addresses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "customer_id" UUID NOT NULL,
    "label" TEXT,
    "address" TEXT NOT NULL,

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_transactions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "ref_type" TEXT,
    "ref_id" UUID,
    "reason" TEXT,
    "approved_by" UUID,

    CONSTRAINT "customer_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "verification_status" TEXT NOT NULL,
    "reference" TEXT,
    "cash_session_id" UUID,
    "note" TEXT,

    CONSTRAINT "customer_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "note" TEXT,
    "balance" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_transactions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "ref_type" TEXT,
    "ref_id" UUID,
    "reason" TEXT,
    "approved_by" UUID,

    CONSTRAINT "supplier_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "reference" TEXT,
    "cash_session_id" UUID,
    "note" TEXT,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "receipt_number" TEXT NOT NULL,
    "customer_id" UUID,
    "cash_session_id" UUID,
    "price_type" TEXT NOT NULL,
    "currency_code" TEXT NOT NULL,
    "currency_exponent" INTEGER NOT NULL,
    "credit_approved_by" UUID,
    "subtotal" BIGINT NOT NULL,
    "line_discount_total" BIGINT NOT NULL,
    "order_discount_total" BIGINT NOT NULL,
    "tax_total" BIGINT NOT NULL,
    "tax_added" BIGINT NOT NULL,
    "rounding_amount" BIGINT NOT NULL,
    "total" BIGINT NOT NULL,
    "paid_total" BIGINT NOT NULL,
    "credit_amount" BIGINT NOT NULL,
    "receipt_snapshot" JSONB NOT NULL,
    "note" TEXT,
    "return_status" TEXT NOT NULL DEFAULT 'NONE',
    "last_seq" BIGINT NOT NULL,

    CONSTRAINT "sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sale_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "variant_id" UUID NOT NULL,
    "product_unit_id" UUID NOT NULL,
    "product_name" TEXT NOT NULL,
    "variant_name" TEXT NOT NULL,
    "sku" TEXT,
    "barcode" TEXT,
    "unit_name" TEXT NOT NULL,
    "unit_factor" DECIMAL(14,3) NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_price" BIGINT NOT NULL,
    "unit_cost" DECIMAL(19,4),
    "gross_amount" BIGINT NOT NULL,
    "discount_amount" BIGINT NOT NULL,
    "order_discount_share" BIGINT NOT NULL,
    "tax_rate_bp" INTEGER NOT NULL,
    "tax_inclusive" BOOLEAN NOT NULL,
    "tax_amount" BIGINT NOT NULL,
    "net_total" BIGINT NOT NULL,

    CONSTRAINT "sale_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_discounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sale_id" UUID NOT NULL,
    "sale_item_id" UUID,
    "kind" TEXT NOT NULL,
    "value" BIGINT NOT NULL,
    "amount" BIGINT NOT NULL,
    "limit_bp" INTEGER NOT NULL,
    "reason" TEXT,
    "approved_by" UUID,

    CONSTRAINT "sale_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sale_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "tendered" BIGINT,
    "change_given" BIGINT,
    "verification_status" TEXT NOT NULL,
    "reference" TEXT,

    CONSTRAINT "sale_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_returns" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "original_sale_id" UUID NOT NULL,
    "return_number" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT,
    "total" BIGINT NOT NULL,
    "credit_reduction" BIGINT NOT NULL,
    "refund_total" BIGINT NOT NULL,
    "cash_session_id" UUID,
    "approved_by" UUID,

    CONSTRAINT "sale_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_return_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sale_return_id" UUID NOT NULL,
    "sale_item_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "amount" BIGINT NOT NULL,
    "tax_amount" BIGINT NOT NULL,
    "restock" BOOLEAN NOT NULL,

    CONSTRAINT "sale_return_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "sale_return_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "verification_status" TEXT NOT NULL,
    "reference" TEXT,
    "cash_session_id" UUID,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "average_cost" DECIMAL(19,4),
    "last_seq" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movements" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "type" TEXT NOT NULL,
    "unit_cost" DECIMAL(19,4),
    "ref_type" TEXT,
    "ref_id" UUID,
    "reason" TEXT,

    CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_adjustments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "stock_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_adjustment_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stock_adjustment_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity_delta" DECIMAL(14,3) NOT NULL,
    "expected_quantity" DECIMAL(14,3) NOT NULL,
    "counted_quantity" DECIMAL(14,3) NOT NULL,

    CONSTRAINT "stock_adjustment_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "from_branch_id" UUID NOT NULL,
    "to_branch_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(6),
    "received_at" TIMESTAMPTZ(6),

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stock_transfer_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity_sent" DECIMAL(14,3) NOT NULL,
    "quantity_received" DECIMAL(14,3) NOT NULL,

    CONSTRAINT "stock_transfer_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchases" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "branch_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_number" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "ordered_at" TIMESTAMPTZ(6),
    "total" BIGINT NOT NULL,
    "note" TEXT,
    "cancel_reason" TEXT,

    CONSTRAINT "purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purchase_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "product_unit_id" UUID NOT NULL,
    "unit_factor" DECIMAL(14,3) NOT NULL,
    "ordered_quantity" DECIMAL(14,3) NOT NULL,
    "received_quantity" DECIMAL(14,3) NOT NULL,
    "unit_cost" BIGINT NOT NULL,
    "line_total" BIGINT NOT NULL,

    CONSTRAINT "purchase_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_receipts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "note" TEXT,

    CONSTRAINT "purchase_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_receipt_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purchase_receipt_id" UUID NOT NULL,
    "purchase_item_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_cost" BIGINT NOT NULL,

    CONSTRAINT "purchase_receipt_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "reference" TEXT,
    "cash_session_id" UUID,

    CONSTRAINT "purchase_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "updated_by" UUID,
    "last_seq" BIGINT,
    "name" TEXT NOT NULL,
    "name_alt" TEXT,
    "is_active" BOOLEAN NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "method" TEXT NOT NULL,
    "note" TEXT,
    "cash_session_id" UUID,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "opening_float" BIGINT NOT NULL,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    "expected_amount" BIGINT,
    "counted_amount" BIGINT,
    "difference" BIGINT,
    "note" TEXT,
    "last_seq" BIGINT NOT NULL,

    CONSTRAINT "cash_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_movements" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "created_by" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "business_date" DATE NOT NULL,
    "op_id" UUID NOT NULL,
    "cash_session_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "ref_type" TEXT,
    "ref_id" UUID,
    "note" TEXT,

    CONSTRAINT "cash_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_sync_heads" (
    "organization_id" UUID NOT NULL,
    "last_seq" BIGINT NOT NULL,
    "sync_epoch" UUID NOT NULL,

    CONSTRAINT "organization_sync_heads_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "change_log" (
    "organization_id" UUID NOT NULL,
    "seq" BIGINT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "branch_id" UUID,
    "action" TEXT NOT NULL,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "change_log_pkey" PRIMARY KEY ("organization_id","seq","entity_type","entity_id")
);

-- CreateTable
CREATE TABLE "sync_operations" (
    "organization_id" UUID NOT NULL,
    "op_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "device_seq" BIGINT NOT NULL,
    "type" TEXT NOT NULL,
    "payload_version" INTEGER NOT NULL,
    "branch_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "payload_hash" BYTEA NOT NULL,
    "actor_member_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL,
    "result" JSONB,
    "server_seq" BIGINT NOT NULL,
    "batch_id" UUID NOT NULL,

    CONSTRAINT "sync_operations_pkey" PRIMARY KEY ("organization_id","op_id")
);

-- CreateTable
CREATE TABLE "sync_batches" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_id" UUID NOT NULL,
    "op_count" INTEGER NOT NULL,
    "applied_count" INTEGER NOT NULL,
    "duplicate_count" INTEGER NOT NULL,
    "rejected_count" INTEGER NOT NULL,
    "duration_ms" INTEGER NOT NULL,

    CONSTRAINT "sync_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_rejections" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_id" UUID NOT NULL,
    "op_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "sync_rejections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_conflicts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "branch_id" UUID,
    "op_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "details" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "resolution" JSONB,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "last_seq" BIGINT,

    CONSTRAINT "sync_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quarantined_operations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "op_id" UUID NOT NULL,
    "device_seq" BIGINT NOT NULL,
    "envelope" JSONB NOT NULL,
    "envelope_hash" BYTEA NOT NULL,
    "received_via" TEXT NOT NULL,
    "received_ip" TEXT,
    "decision" TEXT NOT NULL DEFAULT 'PENDING',
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "result" JSONB,

    CONSTRAINT "quarantined_operations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bootstrap_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device_id" UUID NOT NULL,
    "snapshot_cursor" BIGINT NOT NULL,
    "manifest" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "bootstrap_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_plans" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_amount" BIGINT NOT NULL,
    "currency_code" TEXT NOT NULL,
    "billing_interval" TEXT NOT NULL,
    "is_public" BOOLEAN NOT NULL,

    CONSTRAINT "subscription_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_features" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "subscription_features_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "plan_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "current_period_start" TIMESTAMPTZ(6) NOT NULL,
    "current_period_end" TIMESTAMPTZ(6) NOT NULL,
    "trial_ends_at" TIMESTAMPTZ(6),
    "cancel_at_period_end" BOOLEAN NOT NULL,
    "scheduled_plan_id" UUID,
    "overrides" JSONB,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "subscription_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "transaction_ref" TEXT NOT NULL,
    "proof_object_key" TEXT NOT NULL,
    "plan_id" UUID NOT NULL,
    "months" INTEGER NOT NULL,
    "expected_amount" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "reject_reason" TEXT,

    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_admins" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "totp_secret_encrypted" TEXT NOT NULL,

    CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "device_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "branches_organization_id_code_key" ON "branches"("organization_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "branches_organization_id_id_key" ON "branches"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_members_organization_id_user_id_key" ON "organization_members"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_members_organization_id_id_key" ON "organization_members"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_organization_id_id_key" ON "roles"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");

-- CreateIndex
CREATE UNIQUE INDEX "user_roles_organization_id_id_key" ON "user_roles"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_invitations_organization_id_id_key" ON "staff_invitations"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "user_sessions_refresh_token_hash_key" ON "user_sessions"("refresh_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "device_challenges_nonce_hash_key" ON "device_challenges"("nonce_hash");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_scope_key_key" ON "idempotency_keys"("scope", "key");

-- CreateIndex
CREATE UNIQUE INDEX "organization_settings_organization_id_key_key" ON "organization_settings"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "organization_settings_organization_id_id_key" ON "organization_settings"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "branch_settings_organization_id_branch_id_key_key" ON "branch_settings"("organization_id", "branch_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "branch_settings_organization_id_id_key" ON "branch_settings"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "devices_organization_id_branch_id_device_code_key" ON "devices"("organization_id", "branch_id", "device_code");

-- CreateIndex
CREATE UNIQUE INDEX "devices_organization_id_id_key" ON "devices"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "device_sessions_token_jti_key" ON "device_sessions"("token_jti");

-- CreateIndex
CREATE UNIQUE INDEX "device_sessions_organization_id_id_key" ON "device_sessions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "device_authorizations_organization_id_id_key" ON "device_authorizations"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "units_organization_id_id_key" ON "units"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tax_rates_organization_id_id_key" ON "tax_rates"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_categories_organization_id_id_key" ON "product_categories"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "products_organization_id_id_key" ON "products"("organization_id", "id");

-- CreateIndex
CREATE INDEX "product_images_organization_id_product_id_sort_order_idx" ON "product_images"("organization_id", "product_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "product_images_organization_id_id_key" ON "product_images"("organization_id", "id");

-- CreateIndex
CREATE INDEX "product_variants_organization_id_product_id_idx" ON "product_variants"("organization_id", "product_id");

-- CreateIndex
CREATE INDEX "product_variants_organization_id_sku_idx" ON "product_variants"("organization_id", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_organization_id_id_key" ON "product_variants"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_units_organization_id_variant_id_unit_id_key" ON "product_units"("organization_id", "variant_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_units_organization_id_id_key" ON "product_units"("organization_id", "id");

-- CreateIndex
CREATE INDEX "product_barcodes_organization_id_code_idx" ON "product_barcodes"("organization_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "product_barcodes_organization_id_id_key" ON "product_barcodes"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_prices_organization_id_id_key" ON "product_prices"("organization_id", "id");

-- CreateIndex
CREATE INDEX "customers_organization_id_phone_idx" ON "customers"("organization_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "customers_organization_id_id_key" ON "customers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_addresses_organization_id_id_key" ON "customer_addresses"("organization_id", "id");

-- CreateIndex
CREATE INDEX "customer_transactions_organization_id_customer_id_occurred__idx" ON "customer_transactions"("organization_id", "customer_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "customer_transactions_organization_id_id_key" ON "customer_transactions"("organization_id", "id");

-- CreateIndex
CREATE INDEX "customer_payments_organization_id_branch_id_business_date_idx" ON "customer_payments"("organization_id", "branch_id", "business_date");

-- CreateIndex
CREATE UNIQUE INDEX "customer_payments_organization_id_id_key" ON "customer_payments"("organization_id", "id");

-- CreateIndex
CREATE INDEX "suppliers_organization_id_phone_idx" ON "suppliers"("organization_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_organization_id_id_key" ON "suppliers"("organization_id", "id");

-- CreateIndex
CREATE INDEX "supplier_transactions_organization_id_supplier_id_occurred__idx" ON "supplier_transactions"("organization_id", "supplier_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_transactions_organization_id_id_key" ON "supplier_transactions"("organization_id", "id");

-- CreateIndex
CREATE INDEX "supplier_payments_organization_id_branch_id_business_date_idx" ON "supplier_payments"("organization_id", "branch_id", "business_date");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_organization_id_id_key" ON "supplier_payments"("organization_id", "id");

-- CreateIndex
CREATE INDEX "sales_organization_id_branch_id_business_date_idx" ON "sales"("organization_id", "branch_id", "business_date");

-- CreateIndex
CREATE INDEX "sales_organization_id_receipt_number_idx" ON "sales"("organization_id", "receipt_number");

-- CreateIndex
CREATE INDEX "sales_organization_id_customer_id_idx" ON "sales"("organization_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_organization_id_id_key" ON "sales"("organization_id", "id");

-- CreateIndex
CREATE INDEX "sale_items_sale_id_idx" ON "sale_items"("sale_id");

-- CreateIndex
CREATE INDEX "sale_items_organization_id_variant_id_idx" ON "sale_items"("organization_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_sale_id_line_no_key" ON "sale_items"("sale_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_organization_id_id_key" ON "sale_items"("organization_id", "id");

-- CreateIndex
CREATE INDEX "sale_discounts_sale_id_idx" ON "sale_discounts"("sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_discounts_organization_id_id_key" ON "sale_discounts"("organization_id", "id");

-- CreateIndex
CREATE INDEX "sale_payments_sale_id_idx" ON "sale_payments"("sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_payments_organization_id_id_key" ON "sale_payments"("organization_id", "id");

-- CreateIndex
CREATE INDEX "sale_returns_organization_id_original_sale_id_idx" ON "sale_returns"("organization_id", "original_sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_returns_organization_id_id_key" ON "sale_returns"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_return_items_organization_id_id_key" ON "sale_return_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_organization_id_id_key" ON "refunds"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_organization_id_branch_id_variant_id_key" ON "inventory"("organization_id", "branch_id", "variant_id");

-- CreateIndex
CREATE INDEX "inventory_movements_organization_id_branch_id_variant_id_oc_idx" ON "inventory_movements"("organization_id", "branch_id", "variant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "inventory_movements_ref_type_ref_id_idx" ON "inventory_movements"("ref_type", "ref_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_organization_id_id_key" ON "inventory_movements"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustments_organization_id_id_key" ON "stock_adjustments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustment_items_organization_id_id_key" ON "stock_adjustment_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_organization_id_id_key" ON "stock_transfers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_items_organization_id_id_key" ON "stock_transfer_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_organization_id_id_key" ON "purchases"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_organization_id_id_key" ON "purchase_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_receipts_organization_id_id_key" ON "purchase_receipts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_receipt_items_organization_id_id_key" ON "purchase_receipt_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_payments_organization_id_id_key" ON "purchase_payments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_organization_id_id_key" ON "expense_categories"("organization_id", "id");

-- CreateIndex
CREATE INDEX "expenses_organization_id_branch_id_business_date_idx" ON "expenses"("organization_id", "branch_id", "business_date");

-- CreateIndex
CREATE INDEX "expenses_organization_id_category_id_idx" ON "expenses"("organization_id", "category_id");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_organization_id_id_key" ON "expenses"("organization_id", "id");

-- CreateIndex
CREATE INDEX "cash_sessions_organization_id_branch_id_business_date_idx" ON "cash_sessions"("organization_id", "branch_id", "business_date");

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_organization_id_id_key" ON "cash_sessions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_movements_organization_id_id_key" ON "cash_movements"("organization_id", "id");

-- CreateIndex
CREATE INDEX "change_log_changed_at_idx" ON "change_log"("changed_at");

-- CreateIndex
CREATE INDEX "sync_operations_organization_id_device_id_device_seq_idx" ON "sync_operations"("organization_id", "device_id", "device_seq");

-- CreateIndex
CREATE UNIQUE INDEX "sync_operations_device_id_device_seq_key" ON "sync_operations"("device_id", "device_seq");

-- CreateIndex
CREATE UNIQUE INDEX "sync_batches_organization_id_id_key" ON "sync_batches"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sync_rejections_organization_id_op_id_key" ON "sync_rejections"("organization_id", "op_id");

-- CreateIndex
CREATE UNIQUE INDEX "sync_rejections_organization_id_id_key" ON "sync_rejections"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sync_conflicts_organization_id_id_key" ON "sync_conflicts"("organization_id", "id");

-- CreateIndex
CREATE INDEX "quarantined_operations_organization_id_decision_device_id_d_idx" ON "quarantined_operations"("organization_id", "decision", "device_id", "device_seq");

-- CreateIndex
CREATE UNIQUE INDEX "quarantined_operations_organization_id_device_id_op_id_key" ON "quarantined_operations"("organization_id", "device_id", "op_id");

-- CreateIndex
CREATE UNIQUE INDEX "quarantined_operations_organization_id_id_key" ON "quarantined_operations"("organization_id", "id");

-- CreateIndex
CREATE INDEX "bootstrap_sessions_expires_at_idx" ON "bootstrap_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "bootstrap_sessions_organization_id_id_key" ON "bootstrap_sessions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_plans_code_key" ON "subscription_plans"("code");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_features_plan_id_key_key" ON "subscription_features"("plan_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_organization_id_key" ON "subscriptions"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_organization_id_id_key" ON "subscriptions"("organization_id", "id");

-- CreateIndex
CREATE INDEX "subscription_payments_status_created_at_idx" ON "subscription_payments"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_payments_organization_id_id_key" ON "subscription_payments"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_organization_id_role_id_fkey" FOREIGN KEY ("organization_id", "role_id") REFERENCES "roles"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_organization_id_role_id_fkey" FOREIGN KEY ("organization_id", "role_id") REFERENCES "roles"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_organization_id_role_id_fkey" FOREIGN KEY ("organization_id", "role_id") REFERENCES "roles"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_challenges" ADD CONSTRAINT "device_challenges_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_settings" ADD CONSTRAINT "branch_settings_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_authorizations" ADD CONSTRAINT "device_authorizations_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_sync_states" ADD CONSTRAINT "device_sync_states_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_organization_id_parent_id_fkey" FOREIGN KEY ("organization_id", "parent_id") REFERENCES "product_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_category_id_fkey" FOREIGN KEY ("organization_id", "category_id") REFERENCES "product_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_tax_rate_id_fkey" FOREIGN KEY ("organization_id", "tax_rate_id") REFERENCES "tax_rates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_organization_id_base_unit_id_fkey" FOREIGN KEY ("organization_id", "base_unit_id") REFERENCES "units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_organization_id_unit_id_fkey" FOREIGN KEY ("organization_id", "unit_id") REFERENCES "units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_organization_id_product_unit_id_fkey" FOREIGN KEY ("organization_id", "product_unit_id") REFERENCES "product_units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_organization_id_product_unit_id_fkey" FOREIGN KEY ("organization_id", "product_unit_id") REFERENCES "product_units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_organization_id_customer_id_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_transactions" ADD CONSTRAINT "customer_transactions_organization_id_customer_id_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_organization_id_customer_id_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_transactions" ADD CONSTRAINT "supplier_transactions_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_organization_id_customer_id_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "customers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_organization_id_product_unit_id_fkey" FOREIGN KEY ("organization_id", "product_unit_id") REFERENCES "product_units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_organization_id_sale_item_id_fkey" FOREIGN KEY ("organization_id", "sale_item_id") REFERENCES "sale_items"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_organization_id_original_sale_id_fkey" FOREIGN KEY ("organization_id", "original_sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_items" ADD CONSTRAINT "sale_return_items_organization_id_sale_return_id_fkey" FOREIGN KEY ("organization_id", "sale_return_id") REFERENCES "sale_returns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_items" ADD CONSTRAINT "sale_return_items_organization_id_sale_item_id_fkey" FOREIGN KEY ("organization_id", "sale_item_id") REFERENCES "sale_items"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_sale_return_id_fkey" FOREIGN KEY ("organization_id", "sale_return_id") REFERENCES "sale_returns"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_organization_id_stock_adjustment_id_fkey" FOREIGN KEY ("organization_id", "stock_adjustment_id") REFERENCES "stock_adjustments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_organization_id_from_branch_id_fkey" FOREIGN KEY ("organization_id", "from_branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_organization_id_to_branch_id_fkey" FOREIGN KEY ("organization_id", "to_branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_organization_id_stock_transfer_id_fkey" FOREIGN KEY ("organization_id", "stock_transfer_id") REFERENCES "stock_transfers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_organization_id_purchase_id_fkey" FOREIGN KEY ("organization_id", "purchase_id") REFERENCES "purchases"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_organization_id_product_unit_id_fkey" FOREIGN KEY ("organization_id", "product_unit_id") REFERENCES "product_units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_organization_id_purchase_id_fkey" FOREIGN KEY ("organization_id", "purchase_id") REFERENCES "purchases"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_receipt_items" ADD CONSTRAINT "purchase_receipt_items_organization_id_purchase_receipt_id_fkey" FOREIGN KEY ("organization_id", "purchase_receipt_id") REFERENCES "purchase_receipts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_receipt_items" ADD CONSTRAINT "purchase_receipt_items_organization_id_purchase_item_id_fkey" FOREIGN KEY ("organization_id", "purchase_item_id") REFERENCES "purchase_items"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_payments" ADD CONSTRAINT "purchase_payments_organization_id_purchase_id_fkey" FOREIGN KEY ("organization_id", "purchase_id") REFERENCES "purchases"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_payments" ADD CONSTRAINT "purchase_payments_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_category_id_fkey" FOREIGN KEY ("organization_id", "category_id") REFERENCES "expense_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_operations" ADD CONSTRAINT "sync_operations_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_batches" ADD CONSTRAINT "sync_batches_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_rejections" ADD CONSTRAINT "sync_rejections_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_conflicts" ADD CONSTRAINT "sync_conflicts_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_conflicts" ADD CONSTRAINT "sync_conflicts_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quarantined_operations" ADD CONSTRAINT "quarantined_operations_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quarantined_operations" ADD CONSTRAINT "quarantined_operations_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bootstrap_sessions" ADD CONSTRAINT "bootstrap_sessions_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_features" ADD CONSTRAINT "subscription_features_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_scheduled_plan_id_fkey" FOREIGN KEY ("scheduled_plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_organization_id_subscription_id_fkey" FOREIGN KEY ("organization_id", "subscription_id") REFERENCES "subscriptions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- CHECK constraints on enumerations and amounts (DATABASE_SCHEMA.md §2–§11)
-- No arithmetic CHECK on device-submitted money totals: they are accepted and flagged.
-- ===========================================================================

ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_status_check" CHECK (status IN ('ACTIVE','SUSPENDED','REMOVED'));
ALTER TABLE "device_challenges" ADD CONSTRAINT "device_challenges_purpose_check" CHECK (purpose IN ('TOKEN','QUARANTINE'));
ALTER TABLE "devices" ADD CONSTRAINT "devices_status_check" CHECK (status IN ('ACTIVE','REVOKED','REPLACED'));
ALTER TABLE "devices" ADD CONSTRAINT "devices_access_mode_check" CHECK (access_mode IN ('FULL','PUSH_ONLY'));
ALTER TABLE "device_authorizations" ADD CONSTRAINT "device_authorizations_action_check" CHECK (action IN ('REGISTERED','REVOKED','RESTORED','REPLACED'));
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_rate_bp_check" CHECK (rate_bp >= 0);
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_factor_check" CHECK (factor > 0);
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_price_type_check" CHECK (price_type IN ('RETAIL','WHOLESALE'));
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_amount_check" CHECK (amount >= 0);
ALTER TABLE "customer_transactions" ADD CONSTRAINT "customer_transactions_type_check" CHECK (type IN ('SALE_CREDIT','PAYMENT','RETURN_CREDIT','ADJUSTMENT','OPENING'));
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_amount_check" CHECK (amount > 0);
ALTER TABLE "supplier_transactions" ADD CONSTRAINT "supplier_transactions_type_check" CHECK (type IN ('PURCHASE','PAYMENT','ADJUSTMENT','OPENING'));
ALTER TABLE "sales" ADD CONSTRAINT "sales_return_status_check" CHECK (return_status IN ('NONE','PARTIAL','FULL'));
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_quantity_check" CHECK (quantity > 0);
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_kind_check" CHECK (kind IN ('AMOUNT','PERCENT'));
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_method_check" CHECK (method IN ('CASH','KBZPAY','WAVEPAY','BANK_TRANSFER','CARD','OTHER'));
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_verification_status_check" CHECK (verification_status IN ('NOT_REQUIRED','UNVERIFIED','CASHIER_CONFIRMED','GATEWAY_VERIFIED'));
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_type_check" CHECK (type IN ('OPENING','SALE','SALE_RETURN','PURCHASE_RECEIPT','ADJUSTMENT','DAMAGE','EXPIRY','STOCKTAKE','TRANSFER_OUT','TRANSFER_IN'));
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_reason_code_check" CHECK (reason_code IN ('OPENING','STOCKTAKE','DAMAGE','EXPIRY','CORRECTION'));
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_status_check" CHECK (status IN ('DRAFT','SENT','RECEIVED','CANCELLED'));
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_status_check" CHECK (status IN ('DRAFT','ORDERED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED'));
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_amount_check" CHECK (amount > 0);
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_status_check" CHECK (status IN ('OPEN','CLOSED'));
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_type_check" CHECK (type IN ('OPENING','SALE','REFUND','CASH_IN','CASH_OUT','CUSTOMER_PAYMENT','SUPPLIER_PAYMENT','PURCHASE_PAYMENT','EXPENSE'));
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_action_check" CHECK (action IN ('UPSERT','DELETE'));
ALTER TABLE "sync_operations" ADD CONSTRAINT "sync_operations_status_check" CHECK (status IN ('APPLIED','APPLIED_WITH_CONFLICT'));
ALTER TABLE "sync_conflicts" ADD CONSTRAINT "sync_conflicts_severity_check" CHECK (severity IN ('INFO','WARNING','CRITICAL'));
ALTER TABLE "sync_conflicts" ADD CONSTRAINT "sync_conflicts_status_check" CHECK (status IN ('OPEN','RESOLVED','DISMISSED'));
ALTER TABLE "quarantined_operations" ADD CONSTRAINT "quarantined_operations_received_via_check" CHECK (received_via IN ('DEVICE','RECOVERY'));
ALTER TABLE "quarantined_operations" ADD CONSTRAINT "quarantined_operations_decision_check" CHECK (decision IN ('PENDING','APPLIED','DISCARDED'));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_status_check" CHECK (status IN ('TRIALING','ACTIVE','GRACE','EXPIRED','CANCELLED'));
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_method_check" CHECK (method IN ('KBZPAY','WAVEPAY','BANK_TRANSFER'));
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_months_check" CHECK (months > 0);
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_status_check" CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED'));

-- ===========================================================================
-- Special indexes (DATABASE_SCHEMA.md §4, §11, §15)
-- Uniqueness that a legitimate offline action could violate (SKU, barcode,
-- phone, receipt number) is deliberately NOT enforced; those are flagged.
-- ===========================================================================

-- Product images: one row per content hash while the image is not deleted.
CREATE UNIQUE INDEX "product_images_org_product_sha256_active_key"
  ON "product_images" ("organization_id", "product_id", "sha256")
  WHERE "deleted_at" IS NULL;

-- Product prices: identity is (variant, unit, type, branch) with NULL branch = all branches.
CREATE UNIQUE INDEX "product_prices_identity_key"
  ON "product_prices" ("organization_id", "variant_id", "product_unit_id", "price_type",
      COALESCE("branch_id", '00000000-0000-0000-0000-000000000000'::uuid));

-- One active subscription payment per gateway transaction reference.
CREATE UNIQUE INDEX "subscription_payments_method_transaction_ref_active_key"
  ON "subscription_payments" ("method", "transaction_ref")
  WHERE "status" <> 'REJECTED';

-- Cleanup scans.
CREATE INDEX "device_challenges_expires_at_idx" ON "device_challenges" ("expires_at");
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys" ("expires_at");

-- Active product lookup by category and cloud search.
CREATE INDEX "products_org_category_active_idx"
  ON "products" ("organization_id", "category_id")
  WHERE "deleted_at" IS NULL;
CREATE INDEX "products_name_trgm_idx" ON "products" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "products_name_alt_trgm_idx" ON "products" USING GIN ("name_alt" gin_trgm_ops);
CREATE INDEX "product_variants_name_trgm_idx" ON "product_variants" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "product_categories_name_trgm_idx" ON "product_categories" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "product_categories_name_alt_trgm_idx" ON "product_categories" USING GIN ("name_alt" gin_trgm_ops);

-- ===========================================================================
-- Row Level Security (DATABASE_SCHEMA.md §12, §15; ADR-54)
--
-- The API sets, inside each transaction and with is_local = true:
--   set_config('app.org_id', organizationId, true)   -- tenant from the token, never the body
-- Platform operator routes (separate token audience) set in addition:
--   set_config('app.platform', 'on', true)
-- Missing settings fail closed: every tenant policy evaluates to false and rows are hidden.
-- The application role (pos_app) does not own the tables and has NOBYPASSRLS.
-- ===========================================================================

-- organizations is the tenant root: a tenant sees only its own row.
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "organizations" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

-- audit_logs: tenant rows visible to that tenant; platform rows (organization_id IS NULL) only with app.platform.
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "audit_logs" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "bootstrap_sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "bootstrap_sessions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "branch_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "branch_settings" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "branches" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "branches" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "cash_movements" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "cash_movements" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "cash_sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "cash_sessions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "change_log" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "change_log" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "customer_addresses" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "customer_addresses" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "customer_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "customer_payments" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "customer_transactions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "customer_transactions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "customers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "customers" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "device_authorizations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "device_authorizations" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "device_sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "device_sessions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "device_sync_states" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "device_sync_states" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "devices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "devices" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "expense_categories" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "expense_categories" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "expenses" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "expenses" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "inventory" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "inventory" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "inventory_movements" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "inventory_movements" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "organization_members" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "organization_members" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "organization_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "organization_settings" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "organization_sync_heads" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "organization_sync_heads" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "product_barcodes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_barcodes" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "product_categories" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_categories" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "product_images" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_images" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "product_prices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_prices" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "product_units" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_units" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "product_variants" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_variants" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "products" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "purchase_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "purchase_items" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "purchase_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "purchase_payments" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "purchase_receipt_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "purchase_receipt_items" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "purchase_receipts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "purchase_receipts" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "purchases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "purchases" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "quarantined_operations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "quarantined_operations" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "refunds" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "role_permissions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "role_permissions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "roles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "roles" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sale_discounts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sale_discounts" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sale_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sale_items" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sale_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sale_payments" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sale_return_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sale_return_items" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sale_returns" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sale_returns" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sales" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sales" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "staff_invitations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "staff_invitations" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "stock_adjustment_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stock_adjustment_items" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "stock_adjustments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stock_adjustments" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "stock_transfer_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stock_transfer_items" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "stock_transfers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stock_transfers" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "subscription_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "subscription_payments" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "subscriptions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "supplier_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "supplier_payments" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "supplier_transactions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "supplier_transactions" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "suppliers" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sync_batches" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sync_batches" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sync_conflicts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sync_conflicts" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sync_operations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sync_operations" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "sync_rejections" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "sync_rejections" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "tax_rates" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "tax_rates" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "units" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "units" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

ALTER TABLE "user_roles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "user_roles" FOR ALL
  USING (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform', true) = 'on'
    OR "organization_id" = NULLIF(current_setting('app.org_id', true), '')::uuid
  );

-- ===========================================================================
-- Application role privileges (DATABASE_SCHEMA.md §12, SECURITY.md §6)
-- In development scripts/dev-db-init.sql creates pos_app; other environments create
-- their own least-privilege role with the same rights. If the role is absent this
-- block is skipped (for example in migration tests on a bare database).
-- ===========================================================================
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pos_app') THEN
    GRANT USAGE ON SCHEMA "public" TO "pos_app";
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "pos_app";
    -- Audit log is append-only: the application role cannot change or delete rows.
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM "pos_app";
  END IF;
END
$$;
