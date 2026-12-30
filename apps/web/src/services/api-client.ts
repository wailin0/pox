/**
 * Online REST client for user authentication, device registration, cloud
 * administration, reports, conflict/quarantine resolution, recovery import,
 * and subscription management (API_SPECIFICATION.md).
 *
 * Offline POS write paths NEVER call this client — they write locally via
 * `pos-service.ts` and sync asynchronously through `@pos/sync-engine`.
 */
import type { DevicePublicKeyJwk, EncryptedBackupFile } from '@pos/sync-engine';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    if (requestId !== undefined) {
      this.requestId = requestId;
    }
  }
}

export interface AuthUserSession {
  readonly accessToken: string;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  };
  readonly organization: {
    readonly id: string;
    readonly name: string;
  };
  readonly branches: readonly {
    readonly id: string;
    readonly name: string;
    readonly code: string;
  }[];
}

export interface RegisterOrgInput {
  readonly email: string;
  readonly password: string;
  readonly name: string;
  readonly organizationName: string;
  readonly branchName: string;
  readonly branchCode: string;
  readonly pin: string;
}

export interface LoginInput {
  readonly email: string;
  readonly password: string;
}

export interface RegisterDeviceInput {
  readonly branchId: string;
  readonly name: string;
  readonly installationId: string;
  readonly publicKey: DevicePublicKeyJwk;
  readonly appVersion: string;
  readonly replacesDeviceId?: string;
}

export interface RegisterDeviceResponse {
  readonly deviceId: string;
  readonly deviceCode: string;
  readonly branchId: string;
  readonly organizationId: string;
  readonly syncEpoch: string;
}

interface ProblemJson {
  readonly code?: unknown;
  readonly detail?: unknown;
  readonly title?: unknown;
  readonly requestId?: unknown;
}

export class PosApiClient {
  private readonly baseUrl: string;
  private accessToken: string | null = null;

  constructor(baseUrl = '') {
    const trimmed = baseUrl.replace(/\/+$/, '');
    this.baseUrl = trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed;
  }

  setAccessToken(token: string | null): void {
    this.accessToken = token;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  private url(path: string): string {
    return `${this.baseUrl}/v1${path}`;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    options: { readonly body?: unknown; readonly token?: string | null } = {},
  ): Promise<T> {
    const token = options.token !== undefined ? options.token : this.accessToken;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Sync-Protocol': '1',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const hasBody = options.body !== undefined;
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      const init: RequestInit = {
        method,
        headers,
        credentials: 'include',
      };
      if (hasBody) {
        init.body = JSON.stringify(options.body);
      }
      response = await fetch(this.url(path), init);
    } catch (err) {
      throw new ApiClientError(
        0,
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Unable to reach server',
      );
    }

    if (!response.ok) {
      let code = `HTTP_${response.status}`;
      let message = response.statusText || `HTTP ${response.status}`;
      let requestId: string | undefined;
      try {
        const ct = response.headers.get('content-type') ?? '';
        if (ct.includes('json')) {
          const parsed = (await response.json()) as ProblemJson;
          if (typeof parsed.code === 'string') code = parsed.code;
          if (typeof parsed.detail === 'string') message = parsed.detail;
          else if (typeof parsed.title === 'string') message = parsed.title;
          if (typeof parsed.requestId === 'string') requestId = parsed.requestId;
        }
      } catch {
        // Ignore parse failure
      }
      throw new ApiClientError(response.status, code, message, requestId);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  // --- Auth ---

  async register(input: RegisterOrgInput): Promise<AuthUserSession> {
    const session = await this.request<AuthUserSession>('POST', '/auth/register', { body: input });
    this.accessToken = session.accessToken;
    return session;
  }

  async login(input: LoginInput): Promise<AuthUserSession> {
    const session = await this.request<AuthUserSession>('POST', '/auth/login', { body: input });
    this.accessToken = session.accessToken;
    return session;
  }

  async logout(): Promise<void> {
    try {
      await this.request<void>('POST', '/auth/logout');
    } finally {
      this.accessToken = null;
    }
  }

  // --- Devices ---

  async registerDevice(input: RegisterDeviceInput): Promise<RegisterDeviceResponse> {
    return this.request<RegisterDeviceResponse>('POST', '/devices', { body: input });
  }

  async listDevices(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/devices');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async renameDevice(deviceId: string, name: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'PATCH',
      `/devices/${encodeURIComponent(deviceId)}`,
      {
        body: { name },
      },
    );
  }

  async revokeDevice(deviceId: string, reason?: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/devices/${encodeURIComponent(deviceId)}/revoke`,
      { body: reason ? { reason } : {} },
    );
  }

  async restoreDevice(deviceId: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/devices/${encodeURIComponent(deviceId)}/restore`,
      { body: {} },
    );
  }

  // --- Organization, Branches, Settings, Tax Rates, Units ---

  async getOrganization(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/organization');
  }

  async updateOrganization(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('PATCH', '/organization', { body: data });
  }

  async listBranches(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/branches');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async createBranch(data: {
    name: string;
    code: string;
    address?: string;
    phone?: string;
    timeZone?: string;
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/branches', { body: data });
  }

  async listSettings(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/settings');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async updateSetting(
    key: string,
    value: unknown,
    branchId?: string | null,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('PUT', `/settings/${encodeURIComponent(key)}`, {
      body: { value, ...(branchId !== undefined ? { branchId } : {}) },
    });
  }

  async listTaxRates(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/tax-rates');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async createTaxRate(data: {
    name: string;
    rateBp: number;
    isInclusive: boolean;
    isDefault?: boolean;
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/tax-rates', { body: data });
  }

  async listUnits(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/units');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async createUnit(data: {
    name: string;
    symbol: string;
    allowDecimal: boolean;
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/units', { body: data });
  }

  // --- Staff, Invitations, Roles ---

  async listStaff(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/staff');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async inviteStaff(data: {
    email: string;
    name: string;
    roleId: string;
    branchIds: readonly string[];
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/staff/invitations', { body: data });
  }

  async listRoles(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/roles');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async createRole(data: {
    name: string;
    permissions: readonly string[];
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/roles', { body: data });
  }

  // --- Conflicts, Quarantine, Recovery ---

  async listConflicts(status?: string): Promise<readonly Record<string, unknown>[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', `/conflicts${qs}`);
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async resolveConflict(
    conflictId: string,
    resolution: 'KEEP_SERVER' | 'APPLY_REFUSED' | 'ADJUSTED' | 'DISMISSED',
    note?: string,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/conflicts/${encodeURIComponent(conflictId)}/resolve`,
      { body: { resolution, ...(note ? { note } : {}) } },
    );
  }

  async listQuarantine(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/sync/quarantine');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async decideQuarantine(
    quarantineId: string,
    decision: 'APPLIED' | 'DISCARDED',
    note?: string,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/sync/quarantine/${encodeURIComponent(quarantineId)}/decide`,
      { body: { decision, ...(note ? { note } : {}) } },
    );
  }

  async importRecoveryBackup(
    backup: EncryptedBackupFile,
    operations: readonly Record<string, unknown>[],
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/sync/recovery', {
      body: {
        deviceId: backup.header.deviceId,
        deviceCode: backup.header.deviceCode,
        exportedAt: backup.header.exportedAt,
        operations,
      },
    });
  }

  // --- Cloud Reports, Dashboard, Audit ---

  async getDashboard(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/reports/dashboard');
  }

  async getSalesReport(fromDate: string, toDate: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'GET',
      `/reports/sales?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`,
    );
  }

  async listAuditLogs(limit = 50): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', `/audit-logs?limit=${limit}`);
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  // --- Subscription & Manual Payments ---

  async getSubscription(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/subscription');
  }

  async listPlans(): Promise<readonly Record<string, unknown>[]> {
    const res = await this.request<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('GET', '/subscription/plans');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async submitManualPayment(data: {
    planCode: string;
    method: 'KBZPAY' | 'WAVEPAY' | 'BANK_TRANSFER';
    amount: number;
    reference: string;
    note?: string;
  }): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('POST', '/subscription/payments', { body: data });
  }
}
