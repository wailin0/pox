import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type Subscription, type SubscriptionPlan } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { paymentRequired, type FieldError } from '../common/errors.js';

export const PLAN_CODES = ['FREE', 'SOLO', 'PRO', 'BUSINESS', 'ENTERPRISE'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export type EntitlementValue = number | boolean | null;

export interface PlanSeed {
  readonly code: PlanCode;
  readonly name: string;
  readonly priceAmount: number;
  readonly isPublic: boolean;
  readonly features: Readonly<Record<string, EntitlementValue>>;
}

/** Proposed plan data from SUBSCRIPTION_AND_PRICING §1–§2. Stored as data, not constants in logic. */
export const PLAN_SEEDS: readonly PlanSeed[] = [
  {
    code: 'FREE',
    name: 'Free',
    priceAmount: 0,
    isPublic: true,
    features: {
      'devices.max': 1,
      'staff.max': 1,
      'branches.max': 1,
      'products.max': 200,
      'reports.cloudHistoryDays': 30,
      'reports.profit': false,
      'export.csv': true,
      'purchasing.enabled': false,
      'transfers.enabled': false,
    },
  },
  {
    code: 'SOLO',
    name: 'Solo',
    priceAmount: 9_900,
    isPublic: true,
    features: {
      'devices.max': 1,
      'staff.max': 1,
      'branches.max': 1,
      'products.max': null,
      'reports.cloudHistoryDays': 365,
      'reports.profit': true,
      'export.csv': true,
      'purchasing.enabled': true,
      'transfers.enabled': false,
    },
  },
  {
    code: 'PRO',
    name: 'Pro',
    priceAmount: 19_900,
    isPublic: true,
    features: {
      'devices.max': 3,
      'staff.max': 3,
      'branches.max': 1,
      'products.max': null,
      'reports.cloudHistoryDays': null,
      'reports.profit': true,
      'export.csv': true,
      'purchasing.enabled': true,
      'transfers.enabled': false,
    },
  },
  {
    code: 'BUSINESS',
    name: 'Business',
    priceAmount: 49_900,
    isPublic: true,
    features: {
      'devices.max': 10,
      'staff.max': 10,
      'branches.max': 3,
      'products.max': null,
      'reports.cloudHistoryDays': null,
      'reports.profit': true,
      'export.csv': true,
      'purchasing.enabled': true,
      'transfers.enabled': true,
    },
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise',
    priceAmount: 99_000,
    isPublic: true,
    features: {
      'devices.max': null,
      'staff.max': null,
      'branches.max': null,
      'products.max': null,
      'reports.cloudHistoryDays': null,
      'reports.profit': true,
      'export.csv': true,
      'purchasing.enabled': true,
      'transfers.enabled': true,
    },
  },
];

export const TRIAL_DAYS = 14;

export function toInputJson(value: EntitlementValue): Prisma.InputJsonValue {
  // `subscription_features.value` is a required JSONB column: JSON null (not SQL
  // NULL) is how "unlimited" is stored, so Prisma's JsonNull is used here.
  if (value === null) return Prisma.JsonNull as unknown as Prisma.InputJsonValue;
  return value;
}

function fromDbJson(value: unknown): EntitlementValue {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  return null;
}

export interface EffectiveEntitlements {
  readonly planCode: string;
  readonly plan: SubscriptionPlan;
  readonly entitlements: Record<string, EntitlementValue>;
  readonly subscription: Subscription | null;
  readonly periodEnd: Date | null;
}

@Injectable()
export class EntitlementsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getSubscriptionState(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<EffectiveEntitlements> {
    const now = new Date();
    const subscription = await tx.subscription.findUnique({
      where: { organizationId },
      include: {
        plan: { include: { features: true } },
        scheduledPlan: { include: { features: true } },
      },
    });
    const freePlan = await tx.subscriptionPlan.findUniqueOrThrow({
      where: { code: 'FREE' },
      include: { features: true },
    });
    if (!subscription) {
      return {
        planCode: freePlan.code,
        plan: freePlan,
        entitlements: this.featureMap(freePlan.features),
        subscription: null,
        periodEnd: null,
      };
    }
    const active =
      subscription.currentPeriodEnd > now &&
      ['TRIALING', 'ACTIVE', 'CANCELLED'].includes(subscription.status);
    // A scheduled downgrade takes effect at period end; while active the current plan applies.
    const plan = active ? subscription.plan : freePlan;
    const base = this.featureMap(plan.features);
    const overrides = subscription.overrides;
    if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
      for (const [key, value] of Object.entries(overrides as Record<string, unknown>)) {
        if (value === null || typeof value === 'number' || typeof value === 'boolean') {
          base[key] = value;
        }
      }
    }
    return {
      planCode: plan.code,
      plan,
      entitlements: base,
      subscription,
      periodEnd: active ? subscription.currentPeriodEnd : null,
    };
  }

  private featureMap(
    features: ReadonlyArray<{ key: string; value: unknown }>,
  ): Record<string, EntitlementValue> {
    const map: Record<string, EntitlementValue> = {};
    for (const feature of features) {
      map[feature.key] = fromDbJson(feature.value);
    }
    return map;
  }

  async getEffective(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<EffectiveEntitlements> {
    return this.getSubscriptionState(tx, organizationId);
  }

  /**
   * Enforces a numeric plan limit on an online create. `null` (or missing) means
   * unlimited. Offline operations never call this: they are applied and flagged.
   */
  async requireLimit(
    tx: Prisma.TransactionClient,
    organizationId: string,
    key: string,
    currentCount: number,
    errorCode: string,
  ): Promise<void> {
    const state = await this.getSubscriptionState(tx, organizationId);
    const limit = state.entitlements[key];
    if (typeof limit === 'number' && currentCount >= limit) {
      const errors: FieldError[] = [
        {
          path: key,
          code: 'limit_reached',
          message: `Your plan allows ${limit} ${key.replace('.max', '')}`,
        },
      ];
      throw paymentRequired(errorCode, 'Plan limit reached', errors);
    }
  }

  async requireFeature(
    tx: Prisma.TransactionClient,
    organizationId: string,
    key: string,
    errorCode: string,
  ): Promise<void> {
    const state = await this.getSubscriptionState(tx, organizationId);
    if (state.entitlements[key] === false) {
      throw paymentRequired(errorCode, 'This feature is not included in your plan', [
        { path: key, code: 'not_in_plan', message: 'Upgrade to use this feature' },
      ]);
    }
  }

  async entitlementTokenData(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<{ plan: string; entitlements: Record<string, EntitlementValue>; validUntil: Date }> {
    const state = await this.getSubscriptionState(tx, organizationId);
    const now = Date.now();
    const base = state.periodEnd ? state.periodEnd.getTime() : now;
    const validUntil = new Date(Math.max(base, now) + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    return { plan: state.planCode, entitlements: state.entitlements, validUntil };
  }
}
