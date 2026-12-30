import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PERMISSION_CODES } from '@pos/domain';
import { PrismaService } from '../prisma/prisma.service.js';
import { uuidv7 } from '../common/ids.js';
import { PLAN_SEEDS, toInputJson } from '../entitlements/entitlements.service.js';

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  'sale.create': 'Create a sale',
  'sale.discount': 'Give a discount within the role limit',
  'sale.return': 'Record a sale return',
  'sale.refund': 'Refund a return',
  'cash.session': 'Open and close cash sessions',
  'cash.movement': 'Record cash in or out',
  'customer.manage': 'Create and edit customers',
  'customer.credit': 'Sell on credit within the customer limit',
  'customer.credit.manage': 'Set credit limits and approve over-limit credit',
  'customer.payment.receive': 'Receive customer payments',
  'supplier.manage': 'Create and edit suppliers',
  'supplier.payment.record': 'Record supplier and purchase payments',
  'ledger.adjust': 'Post opening or adjusted balances',
  'product.manage': 'Create and edit products, categories and barcodes',
  'product.price.set_initial': 'Set the first retail price of a variant unit',
  'product.price.update': 'Change retail prices',
  'product.cost.update': 'Change standard cost after creation',
  'product.price.wholesale': 'Set wholesale prices',
  'inventory.adjust': 'Post stock adjustments and counts',
  'inventory.transfer': 'Send and receive stock transfers',
  'purchase.manage': 'Create, edit, cancel and receive purchases',
  'expense.manage': 'Record and void expenses, and manage expense categories',
  'report.view': 'View reports',
  'report.profit': 'View cost and profit figures',
  'sync.resolve': 'Review and resolve sync conflicts',
  'sync.quarantine.decide': 'Apply or discard quarantined operations',
  'staff.manage': 'Manage staff and invitations',
  'device.manage': 'Manage devices',
  'settings.manage': 'Manage settings, tax rates and branches',
  'audit.view': 'View the audit trail',
  'role.manage': 'Create, edit and delete custom roles',
  'subscription.manage': 'Manage the subscription',
};

/**
 * Global catalogue seeding (permissions and subscription plans). Safe to run
 * on every start; tenant data is seeded during registration.
 */
@Injectable()
export class SeedService implements OnModuleInit {
  private readonly logger = new Logger(SeedService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.seedPermissions();
    await this.seedPlans();
    this.logger.log('Global catalogue ready');
  }

  async seedPermissions(): Promise<void> {
    for (const code of PERMISSION_CODES) {
      await this.prisma.permission.upsert({
        where: { code },
        create: { id: uuidv7(), code, description: PERMISSION_DESCRIPTIONS[code] ?? code },
        update: { description: PERMISSION_DESCRIPTIONS[code] ?? code },
      });
    }
  }

  async seedPlans(): Promise<void> {
    for (const plan of PLAN_SEEDS) {
      const row = await this.prisma.subscriptionPlan.upsert({
        where: { code: plan.code },
        create: {
          id: uuidv7(),
          code: plan.code,
          name: plan.name,
          priceAmount: BigInt(plan.priceAmount),
          currencyCode: 'MMK',
          billingInterval: 'MONTHLY',
          isPublic: plan.isPublic,
        },
        update: {
          name: plan.name,
          priceAmount: BigInt(plan.priceAmount),
          currencyCode: 'MMK',
          billingInterval: 'MONTHLY',
          isPublic: plan.isPublic,
        },
      });
      for (const [key, value] of Object.entries(plan.features)) {
        await this.prisma.subscriptionFeature.upsert({
          where: { planId_key: { planId: row.id, key } },
          create: { id: uuidv7(), planId: row.id, key, value: toInputJson(value) },
          update: { value: toInputJson(value) },
        });
      }
    }
  }
}
