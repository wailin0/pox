import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { conflict, notFound, paymentRequired, validationFailed } from '../common/errors.js';
import { uuidv7 } from '../common/ids.js';
import { paginate, type ListQuery } from '../common/pagination.js';
import type { AuthContext } from '../auth/auth.types.js';
import type { PlatformTokenClaims } from '../auth/token.service.js';
import { bigIntToNumber } from '../sync/sync.types.js';

const PAYMENT_INSTRUCTIONS = [
  { method: 'KBZPAY', accountName: 'POS Platform Co., Ltd.', accountNumber: '09-770-001-122' },
  { method: 'WAVEPAY', accountName: 'POS Platform Co., Ltd.', accountNumber: '09-770-001-123' },
  {
    method: 'BANK_TRANSFER',
    accountName: 'POS Platform Co., Ltd. (KBZ Bank)',
    accountNumber: '0011-0100-0998-8771',
  },
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class SubscriptionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
  ) {}

  async listPlans() {
    return this.prisma.platform(async (tx) => {
      const plans = await tx.subscriptionPlan.findMany({
        where: { isPublic: true },
        include: { features: true },
        orderBy: { priceAmount: 'asc' },
      });
      return {
        items: plans.map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          priceAmount: bigIntToNumber(p.priceAmount),
          currencyCode: p.currencyCode,
          billingInterval: p.billingInterval,
          entitlements: Object.fromEntries(p.features.map((f) => [f.key, f.value])),
        })),
      };
    });
  }

  async getCurrent(auth: AuthContext) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const state = await this.entitlements.getSubscriptionState(tx, auth.organizationId);
      const [devicesCount, membersCount, branchesCount, productsCount] = await Promise.all([
        tx.device.count({
          where: { organizationId: auth.organizationId, status: 'ACTIVE', accessMode: 'FULL' },
        }),
        tx.organizationMember.count({
          where: {
            organizationId: auth.organizationId,
            status: { in: ['ACTIVE', 'SUSPENDED'] },
            deletedAt: null,
          },
        }),
        tx.branch.count({ where: { organizationId: auth.organizationId, deletedAt: null } }),
        tx.product.count({ where: { organizationId: auth.organizationId, deletedAt: null } }),
      ]);
      const scheduledPlan = state.subscription?.scheduledPlanId
        ? await tx.subscriptionPlan.findUnique({
            where: { id: state.subscription.scheduledPlanId },
          })
        : null;
      return {
        plan: {
          code: state.plan.code,
          name: state.plan.name,
          priceAmount: bigIntToNumber(state.plan.priceAmount),
          currencyCode: state.plan.currencyCode,
        },
        status: state.subscription?.status ?? 'ACTIVE',
        periodStart: state.subscription?.currentPeriodStart.toISOString() ?? null,
        periodEnd: state.subscription?.currentPeriodEnd.toISOString() ?? null,
        trialEndsAt: state.subscription?.trialEndsAt?.toISOString() ?? null,
        cancelAtPeriodEnd: state.subscription?.cancelAtPeriodEnd ?? false,
        scheduledPlanCode: scheduledPlan?.code ?? null,
        entitlements: state.entitlements,
        usage: {
          devices: devicesCount,
          staff: membersCount,
          branches: branchesCount,
          products: productsCount,
        },
      };
    });
  }

  async changePlan(auth: AuthContext, planCode: string, ip: string) {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      const targetPlan = await tx.subscriptionPlan.findUnique({
        where: { code: planCode.toUpperCase() },
        include: { features: true },
      });
      if (!targetPlan) throw validationFailed([{ path: 'planCode', code: 'unknown_plan' }]);

      const sub = await tx.subscription.findUnique({
        where: { organizationId: auth.organizationId },
        include: { plan: true },
      });
      if (!sub) throw notFound('Subscription not found');
      if (sub.plan.code === targetPlan.code && !sub.scheduledPlanId) {
        throw conflict('ALREADY_ON_PLAN', 'Organization is already on this plan');
      }

      // Upgrades require manual payment verification (SUBSCRIPTION §4, API §10).
      if (targetPlan.priceAmount > sub.plan.priceAmount) {
        throw paymentRequired('PAYMENT_REQUIRED', 'Upgrades require a verified payment');
      }

      // Downgrade is scheduled at period end (or immediate if already expired / dropping to FREE from expired).
      const isExpiredOrTrial = sub.status === 'EXPIRED' || sub.status === 'CANCELLED';
      if (isExpiredOrTrial && targetPlan.code === 'FREE') {
        await tx.subscription.update({
          where: { id: sub.id },
          data: {
            planId: targetPlan.id,
            status: 'ACTIVE',
            scheduledPlanId: null,
            cancelAtPeriodEnd: false,
          },
        });
      } else {
        await tx.subscription.update({
          where: { id: sub.id },
          data: { scheduledPlanId: targetPlan.id },
        });
      }

      // If downgrading to lower device limit immediately, excess devices become PUSH_ONLY (Scenario AZ).
      const devFeat = targetPlan.features.find((f) => f.key === 'devices.max');
      const maxDevices = typeof devFeat?.value === 'number' ? devFeat.value : null;
      if (isExpiredOrTrial && maxDevices !== null) {
        await this.markExcessDevicesPushOnly(tx, auth.organizationId, maxDevices);
      }

      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'subscription.change',
        entityType: 'subscription',
        entityId: sub.id,
        before: { planCode: sub.plan.code },
        after: { scheduledPlanCode: targetPlan.code },
        ip,
      });
    });
    return this.getCurrent(auth);
  }

  private async markExcessDevicesPushOnly(
    tx: Parameters<Parameters<PrismaService['tenant']>[1]>[0],
    organizationId: string,
    maxDevices: number,
    retainedIds?: readonly string[],
  ) {
    const active = await tx.device.findMany({
      where: { organizationId, status: 'ACTIVE' },
      orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
    });
    const retainSet = retainedIds
      ? new Set(retainedIds.slice(0, maxDevices))
      : new Set(active.slice(0, maxDevices).map((d) => d.id));
    const now = new Date();
    for (const dev of active) {
      if (retainSet.has(dev.id)) {
        if (dev.accessMode !== 'FULL') {
          await tx.device.update({
            where: { id: dev.id },
            data: { accessMode: 'FULL', pushOnlySince: null },
          });
        }
      } else if (dev.accessMode !== 'PUSH_ONLY') {
        await tx.device.update({
          where: { id: dev.id },
          data: { accessMode: 'PUSH_ONLY', pushOnlySince: now },
        });
      }
    }
  }

  async setRetained(
    auth: AuthContext,
    input: { deviceIds: string[]; memberIds: string[] },
    ip: string,
  ): Promise<void> {
    await this.prisma.tenant(auth.organizationId, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { organizationId: auth.organizationId },
        include: {
          plan: { include: { features: true } },
          scheduledPlan: { include: { features: true } },
        },
      });
      if (!sub) throw notFound('Subscription not found');
      const target = sub.scheduledPlan ?? sub.plan;
      const maxDevicesVal = target.features.find((f) => f.key === 'devices.max')?.value;
      const maxStaffVal = target.features.find((f) => f.key === 'staff.max')?.value;
      if (typeof maxDevicesVal === 'number' && input.deviceIds.length > maxDevicesVal) {
        throw validationFailed([
          { path: 'deviceIds', code: 'too_big', message: `Max ${maxDevicesVal} devices` },
        ]);
      }
      if (typeof maxStaffVal === 'number' && input.memberIds.length > maxStaffVal) {
        throw validationFailed([
          { path: 'memberIds', code: 'too_big', message: `Max ${maxStaffVal} staff` },
        ]);
      }
      if (typeof maxDevicesVal === 'number') {
        await this.markExcessDevicesPushOnly(
          tx,
          auth.organizationId,
          maxDevicesVal,
          input.deviceIds,
        );
      }
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'subscription.retained',
        entityType: 'subscription',
        entityId: sub.id,
        after: input,
        ip,
      });
    });
  }

  getPaymentInstructions() {
    return { items: PAYMENT_INSTRUCTIONS };
  }

  async cancel(auth: AuthContext, ip: string) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { organizationId: auth.organizationId },
      });
      if (!sub) throw notFound('Subscription not found');
      if (!sub.cancelAtPeriodEnd) {
        await tx.subscription.update({
          where: { id: sub.id },
          data: { cancelAtPeriodEnd: true },
        });
        await this.audit.log(tx, {
          organizationId: auth.organizationId,
          actorType: 'USER',
          actorId: auth.userId,
          action: 'subscription.cancel',
          entityType: 'subscription',
          entityId: sub.id,
          ip,
        });
      }
      return { cancelAtPeriodEnd: true };
    });
  }

  async requestPaymentProofUrl(auth: AuthContext, input: { contentType: string; size: number }) {
    if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(input.contentType)) {
      throw validationFailed([{ path: 'contentType', code: 'invalid_type' }]);
    }
    if (input.size <= 0 || input.size > 5 * 1024 * 1024) {
      throw validationFailed([{ path: 'size', code: 'too_big', message: 'Max 5 MB' }]);
    }
    const ext = input.contentType.split('/')[1] ?? 'bin';
    const objectKey = `org/${auth.organizationId}/payments/${uuidv7()}.${ext}`;
    return {
      url: `/v1/uploads/${encodeURIComponent(objectKey)}`,
      objectKey,
    };
  }

  async submitPayment(
    auth: AuthContext,
    input: {
      planCode: string;
      months: number;
      method: 'KBZPAY' | 'WAVEPAY' | 'BANK_TRANSFER';
      amount: number;
      transactionRef: string;
      proofObjectKey: string;
    },
    ip: string,
  ) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const plan = await tx.subscriptionPlan.findUnique({
        where: { code: input.planCode.toUpperCase() },
      });
      if (!plan) throw validationFailed([{ path: 'planCode', code: 'unknown_plan' }]);

      const sub = await tx.subscription.findUnique({
        where: { organizationId: auth.organizationId },
      });
      if (!sub) throw notFound('Subscription not found');

      // Transaction reference must be unused (SUBSCRIPTION §4, API §10).
      const dupRef = await tx.subscriptionPayment.findFirst({
        where: { transactionRef: input.transactionRef },
        select: { id: true },
      });
      if (dupRef)
        throw conflict(
          'DUPLICATE_REFERENCE',
          'This transaction reference has already been submitted',
        );

      // Annual billing: 12 months for price of 10 (SUBSCRIPTION §3).
      const billedMonths = input.months === 12 ? 10 : input.months;
      const expectedAmount = plan.priceAmount * BigInt(billedMonths);
      const id = uuidv7();
      const payment = await tx.subscriptionPayment.create({
        data: {
          id,
          organizationId: auth.organizationId,
          subscriptionId: sub.id,
          method: input.method,
          amount: BigInt(input.amount),
          transactionRef: input.transactionRef,
          proofObjectKey: input.proofObjectKey,
          planId: plan.id,
          months: input.months,
          expectedAmount,
          status: 'PENDING_REVIEW',
        },
      });
      await this.audit.log(tx, {
        organizationId: auth.organizationId,
        actorType: 'USER',
        actorId: auth.userId,
        action: 'subscription.payment_submit',
        entityType: 'subscription_payment',
        entityId: id,
        after: {
          planCode: plan.code,
          months: input.months,
          amount: input.amount,
          method: input.method,
        },
        ip,
      });
      return {
        id: payment.id,
        planCode: plan.code,
        months: payment.months,
        method: payment.method,
        amount: bigIntToNumber(payment.amount),
        expectedAmount: bigIntToNumber(payment.expectedAmount),
        transactionRef: payment.transactionRef,
        status: payment.status,
        createdAt: payment.createdAt.toISOString(),
      };
    });
  }

  async listTenantPayments(auth: AuthContext, query: ListQuery) {
    return this.prisma.tenant(auth.organizationId, async (tx) => {
      const rows = await tx.subscriptionPayment.findMany({
        where: { organizationId: auth.organizationId },
        include: { plan: { select: { code: true, name: true } } },
        orderBy: { createdAt: 'desc' },
      });
      const page = paginate(rows, query);
      return {
        items: page.items.map((p) => ({
          id: p.id,
          planCode: p.plan.code,
          planName: p.plan.name,
          months: p.months,
          method: p.method,
          amount: bigIntToNumber(p.amount),
          expectedAmount: bigIntToNumber(p.expectedAmount),
          transactionRef: p.transactionRef,
          status: p.status,
          rejectReason: p.rejectReason,
          reviewedAt: p.reviewedAt?.toISOString() ?? null,
          createdAt: p.createdAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Platform Operator Console Endpoints (Phase 9)
  // -------------------------------------------------------------------------

  async listPlatformPayments(query: ListQuery & { status?: string | undefined }) {
    return this.prisma.platform(async (tx) => {
      const rows = await tx.subscriptionPayment.findMany({
        where: query.status ? { status: query.status } : {},
        include: { plan: { select: { code: true, name: true } } },
        orderBy: { createdAt: 'desc' },
      });
      const orgIds = [...new Set(rows.map((r) => r.organizationId))];
      const orgs = await tx.organization.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, name: true },
      });
      const orgNames = new Map(orgs.map((o) => [o.id, o.name]));
      const page = paginate(rows, query);
      return {
        items: page.items.map((p) => ({
          id: p.id,
          organizationId: p.organizationId,
          organizationName: orgNames.get(p.organizationId) ?? p.organizationId,
          planCode: p.plan.code,
          planName: p.plan.name,
          months: p.months,
          method: p.method,
          amount: bigIntToNumber(p.amount),
          expectedAmount: bigIntToNumber(p.expectedAmount),
          transactionRef: p.transactionRef,
          proofObjectKey: p.proofObjectKey,
          status: p.status,
          rejectReason: p.rejectReason,
          reviewedAt: p.reviewedAt?.toISOString() ?? null,
          createdAt: p.createdAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  async approvePayment(operator: PlatformTokenClaims, paymentId: string, ip: string) {
    return this.prisma.platform(async (tx) => {
      const payment = await tx.subscriptionPayment.findUnique({
        where: { id: paymentId },
        include: { plan: true, subscription: true },
      });
      if (!payment) throw notFound('Payment not found');
      if (payment.status !== 'PENDING_REVIEW') {
        throw conflict('ALREADY_REVIEWED', 'This payment has already been reviewed');
      }

      const now = new Date();
      const baseStart =
        payment.subscription.status === 'ACTIVE' && payment.subscription.currentPeriodEnd > now
          ? payment.subscription.currentPeriodEnd
          : now;
      const newPeriodEnd = new Date(baseStart.getTime() + payment.months * 30 * DAY_MS);

      const updatedPayment = await tx.subscriptionPayment.update({
        where: { id: payment.id },
        data: {
          status: 'APPROVED',
          reviewedBy: operator.adminId,
          reviewedAt: now,
        },
      });

      await tx.subscription.update({
        where: { id: payment.subscriptionId },
        data: {
          planId: payment.planId,
          status: 'ACTIVE',
          currentPeriodStart: now,
          currentPeriodEnd: newPeriodEnd,
          cancelAtPeriodEnd: false,
          scheduledPlanId: null,
        },
      });

      // Restore any PUSH_ONLY devices to FULL on upgrade/renewal.
      await tx.device.updateMany({
        where: {
          organizationId: payment.organizationId,
          status: 'ACTIVE',
          accessMode: 'PUSH_ONLY',
        },
        data: { accessMode: 'FULL', pushOnlySince: null },
      });

      await tx.auditLog.create({
        data: {
          id: uuidv7(),
          organizationId: payment.organizationId,
          actorType: 'PLATFORM',
          actorId: operator.userId,
          action: 'platform.payment_approve',
          entityType: 'subscription_payment',
          entityId: payment.id,
          after: { planCode: payment.plan.code, newPeriodEnd: newPeriodEnd.toISOString() },
          ip,
          occurredAt: now,
          receivedAt: now,
        },
      });

      return {
        id: updatedPayment.id,
        status: updatedPayment.status,
        reviewedAt: updatedPayment.reviewedAt?.toISOString() ?? null,
        newPeriodEnd: newPeriodEnd.toISOString(),
      };
    });
  }

  async rejectPayment(
    operator: PlatformTokenClaims,
    paymentId: string,
    reason: string,
    ip: string,
  ) {
    return this.prisma.platform(async (tx) => {
      const payment = await tx.subscriptionPayment.findUnique({ where: { id: paymentId } });
      if (!payment) throw notFound('Payment not found');
      if (payment.status !== 'PENDING_REVIEW') {
        throw conflict('ALREADY_REVIEWED', 'This payment has already been reviewed');
      }
      const now = new Date();
      const updated = await tx.subscriptionPayment.update({
        where: { id: payment.id },
        data: {
          status: 'REJECTED',
          reviewedBy: operator.adminId,
          reviewedAt: now,
          rejectReason: reason,
        },
      });
      await tx.auditLog.create({
        data: {
          id: uuidv7(),
          organizationId: payment.organizationId,
          actorType: 'PLATFORM',
          actorId: operator.userId,
          action: 'platform.payment_reject',
          entityType: 'subscription_payment',
          entityId: payment.id,
          after: { reason },
          ip,
          occurredAt: now,
          receivedAt: now,
        },
      });
      return {
        id: updated.id,
        status: updated.status,
        rejectReason: updated.rejectReason,
        reviewedAt: updated.reviewedAt?.toISOString() ?? null,
      };
    });
  }

  async listPlatformOrganizations(query: ListQuery) {
    return this.prisma.platform(async (tx) => {
      const orgs = await tx.organization.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      const subs = await tx.subscription.findMany({
        include: { plan: { select: { code: true, name: true } } },
      });
      const subByOrg = new Map(subs.map((s) => [s.organizationId, s]));
      const page = paginate(orgs, query);
      return {
        items: page.items.map((o) => {
          const sub = subByOrg.get(o.id);
          return {
            id: o.id,
            name: o.name,
            currencyCode: o.currencyCode,
            status: o.status,
            planCode: sub?.plan.code ?? 'FREE',
            subscriptionStatus: sub?.status ?? 'ACTIVE',
            periodEnd: sub?.currentPeriodEnd.toISOString() ?? null,
            createdAt: o.createdAt.toISOString(),
          };
        }),
        nextCursor: page.nextCursor,
      };
    });
  }
}
