import { Module } from '@nestjs/common';
import { appConfigProvider } from './config.provider.js';
import { PrismaService } from './prisma/prisma.service.js';
import { SeedService } from './seed/seed.service.js';
import { ChangeRecorder } from './change/change-recorder.service.js';
import { AuditService } from './audit/audit.service.js';
import { AuditController } from './audit/audit.controller.js';
import { EntitlementsService } from './entitlements/entitlements.service.js';
import { TokenService } from './auth/token.service.js';
import { UserAuthGuard, PermissionsGuard } from './auth/user-auth.guard.js';
import { DeviceAuthGuard } from './auth/device-auth.guard.js';
import { PlatformAuthGuard } from './auth/platform-auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { DeviceAuthService } from './auth/device-auth.service.js';
import { PlatformAuthService } from './auth/platform-auth.service.js';
import { AuthController, PlatformAuthController } from './auth/auth.controller.js';
import { IdempotencyService } from './common/idempotency.service.js';
import { RateLimitService } from './common/rate-limit.service.js';
import { OrganizationsService } from './organizations/organizations.service.js';
import { OrganizationsController } from './organizations/organizations.controller.js';
import { BranchesService } from './branches/branches.service.js';
import { BranchesController } from './branches/branches.controller.js';
import { RolesService } from './roles/roles.service.js';
import { RolesController } from './roles/roles.controller.js';
import { StaffService } from './staff/staff.service.js';
import { StaffController } from './staff/staff.controller.js';
import { SettingsService } from './settings/settings.service.js';
import { SettingsController } from './settings/settings.controller.js';
import { TaxRatesService } from './tax-rates/tax-rates.service.js';
import { TaxRatesController } from './tax-rates/tax-rates.controller.js';
import { UnitsService } from './units/units.service.js';
import { UnitsController } from './units/units.controller.js';
import { DevicesService } from './devices/devices.service.js';
import { DevicesController, DeviceHeartbeatController } from './devices/devices.controller.js';
import { HealthController } from './health/health.controller.js';
import { SyncDispatcherService } from './sync/sync-dispatcher.service.js';
import { SyncService } from './sync/sync.service.js';
import { SyncController } from './sync/sync.controller.js';
import { CatalogService } from './catalog/catalog.service.js';
import { CatalogController } from './catalog/catalog.controller.js';
import { PartiesService } from './parties/parties.service.js';
import { PartiesController } from './parties/parties.controller.js';
import { FactsService } from './facts/facts.service.js';
import { FactsController } from './facts/facts.controller.js';
import { ReportsService } from './reports/reports.service.js';
import { ReportsController } from './reports/reports.controller.js';
import { SubscriptionsService } from './subscriptions/subscriptions.service.js';
import {
  PlatformController,
  SubscriptionsController,
} from './subscriptions/subscriptions.controller.js';

@Module({
  controllers: [
    HealthController,
    AuthController,
    PlatformAuthController,
    OrganizationsController,
    BranchesController,
    StaffController,
    RolesController,
    SettingsController,
    TaxRatesController,
    UnitsController,
    DevicesController,
    DeviceHeartbeatController,
    SyncController,
    CatalogController,
    PartiesController,
    FactsController,
    ReportsController,
    AuditController,
    SubscriptionsController,
    PlatformController,
  ],
  providers: [
    appConfigProvider,
    PrismaService,
    SeedService,
    ChangeRecorder,
    AuditService,
    EntitlementsService,
    TokenService,
    UserAuthGuard,
    PermissionsGuard,
    DeviceAuthGuard,
    PlatformAuthGuard,
    AuthService,
    DeviceAuthService,
    PlatformAuthService,
    IdempotencyService,
    RateLimitService,
    OrganizationsService,
    BranchesService,
    RolesService,
    StaffService,
    SettingsService,
    TaxRatesService,
    UnitsService,
    DevicesService,
    SyncDispatcherService,
    SyncService,
    CatalogService,
    PartiesService,
    FactsService,
    ReportsService,
    SubscriptionsService,
  ],
})
export class AppModule {}
