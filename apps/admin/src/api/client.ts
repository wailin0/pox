export type PaymentMethod = 'KBZPAY' | 'WAVEPAY' | 'BANK_TRANSFER';

export type PaymentStatus = 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';

export type PaymentStatusFilter = PaymentStatus | 'ALL';

export type SubscriptionStatus = 'TRIALING' | 'ACTIVE' | 'GRACE' | 'EXPIRED' | 'CANCELLED';

export interface PlatformLoginInput {
  email: string;
  password: string;
  totp: string;
}

export interface PlatformLoginResponse {
  accessToken: string;
}

export interface PlatformPayment {
  id: string;
  organizationId: string;
  organizationName: string;
  planCode: string;
  planName: string;
  months: number;
  method: PaymentMethod;
  amount: number;
  expectedAmount: number;
  transactionRef: string;
  proofObjectKey: string;
  status: PaymentStatus;
  rejectReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface ApprovePaymentResponse {
  id: string;
  status: PaymentStatus;
  reviewedAt: string | null;
  newPeriodEnd: string;
}

export interface RejectPaymentResponse {
  id: string;
  status: PaymentStatus;
  rejectReason: string | null;
  reviewedAt: string | null;
}

export interface PlatformOrganization {
  id: string;
  name: string;
  currencyCode: string;
  status: string;
  planCode: string;
  subscriptionStatus: SubscriptionStatus;
  periodEnd: string | null;
  createdAt: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListQueryOptions {
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface ListPaymentsOptions extends ListQueryOptions {
  status?: PaymentStatusFilter | undefined;
}

export interface FieldValidationError {
  path: string;
  code: string;
  message?: string | undefined;
}

export interface Rfc9457Problem {
  type?: string | undefined;
  title?: string | undefined;
  status?: number | undefined;
  code?: string | undefined;
  detail?: string | undefined;
  requestId?: string | undefined;
  errors?: readonly FieldValidationError[] | undefined;
}

export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly requestId: string | undefined;
  readonly fieldErrors: readonly FieldValidationError[];

  constructor(params: {
    status: number;
    code: string;
    title: string;
    detail?: string | undefined;
    requestId?: string | undefined;
    fieldErrors?: readonly FieldValidationError[] | undefined;
  }) {
    super(params.detail ?? params.title ?? params.code);
    this.name = 'AdminApiError';
    this.status = params.status;
    this.code = params.code;
    this.title = params.title;
    this.detail = params.detail;
    this.requestId = params.requestId;
    this.fieldErrors = params.fieldErrors ?? [];
  }
}

export interface AdminApiClientOptions {
  baseUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  onUnauthorized?: (() => void) | undefined;
}

function defaultErrorCodeForStatus(status: number): string {
  switch (status) {
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 422:
      return 'VALIDATION_FAILED';
    case 423:
      return 'LOCKED';
    case 429:
      return 'RATE_LIMITED';
    default:
      return status >= 500 ? 'INTERNAL' : 'UNKNOWN_ERROR';
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseProblem(body: unknown, status: number, fallbackTitle: string): AdminApiError {
  if (isObjectRecord(body)) {
    const code =
      typeof body.code === 'string' && body.code.length > 0
        ? body.code
        : defaultErrorCodeForStatus(status);
    const title =
      typeof body.title === 'string' && body.title.length > 0 ? body.title : fallbackTitle;
    const detail = typeof body.detail === 'string' ? body.detail : undefined;
    const requestId = typeof body.requestId === 'string' ? body.requestId : undefined;
    const fieldErrors: FieldValidationError[] = Array.isArray(body.errors)
      ? body.errors
          .filter(
            (item): item is Record<string, unknown> =>
              isObjectRecord(item) &&
              typeof item.path === 'string' &&
              typeof item.code === 'string',
          )
          .map((item) => ({
            path: item.path as string,
            code: item.code as string,
            message: typeof item.message === 'string' ? item.message : undefined,
          }))
      : [];

    return new AdminApiError({
      status: typeof body.status === 'number' ? body.status : status,
      code,
      title,
      detail,
      requestId,
      fieldErrors,
    });
  }

  return new AdminApiError({
    status,
    code: defaultErrorCodeForStatus(status),
    title: fallbackTitle,
  });
}

/**
 * Typed HTTP client for Platform Operator endpoints.
 * Keeps the operator bearer token strictly in memory (SECURITY.md §2).
 */
export class AdminApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onUnauthorized: (() => void) | undefined;
  private accessToken: string | null = null;

  constructor(options?: AdminApiClientOptions) {
    this.baseUrl = (options?.baseUrl ?? '/v1').replace(/\/+$/, '');
    this.fetchImpl =
      options?.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    this.onUnauthorized = options?.onUnauthorized;
  }

  getToken(): string | null {
    return this.accessToken;
  }

  setToken(token: string | null): void {
    this.accessToken = token;
  }

  clearToken(): void {
    this.accessToken = null;
  }

  isAuthenticated(): boolean {
    return this.accessToken !== null && this.accessToken.length > 0;
  }

  async login(input: PlatformLoginInput): Promise<PlatformLoginResponse> {
    const data = await this.request<PlatformLoginResponse>('POST', '/platform/auth/login', {
      body: {
        email: input.email.trim(),
        password: input.password,
        totp: input.totp.trim(),
      },
      authenticated: false,
    });
    this.accessToken = data.accessToken;
    return data;
  }

  async listPayments(options?: ListPaymentsOptions): Promise<PaginatedResponse<PlatformPayment>> {
    const params = new URLSearchParams();
    if (options?.status && options.status !== 'ALL') {
      params.set('status', options.status);
    }
    if (options?.limit !== undefined) {
      params.set('limit', String(options.limit));
    }
    if (options?.cursor) {
      params.set('cursor', options.cursor);
    }
    const query = params.toString();
    const path = query ? `/platform/payments?${query}` : '/platform/payments';
    return this.request<PaginatedResponse<PlatformPayment>>('GET', path, {
      authenticated: true,
    });
  }

  async approvePayment(paymentId: string): Promise<ApprovePaymentResponse> {
    return this.request<ApprovePaymentResponse>(
      'POST',
      `/platform/payments/${encodeURIComponent(paymentId)}/approve`,
      { authenticated: true },
    );
  }

  async rejectPayment(paymentId: string, reason: string): Promise<RejectPaymentResponse> {
    return this.request<RejectPaymentResponse>(
      'POST',
      `/platform/payments/${encodeURIComponent(paymentId)}/reject`,
      {
        body: { reason: reason.trim() },
        authenticated: true,
      },
    );
  }

  async listOrganizations(
    options?: ListQueryOptions,
  ): Promise<PaginatedResponse<PlatformOrganization>> {
    const params = new URLSearchParams();
    if (options?.limit !== undefined) {
      params.set('limit', String(options.limit));
    }
    if (options?.cursor) {
      params.set('cursor', options.cursor);
    }
    const query = params.toString();
    const path = query ? `/platform/organizations?${query}` : '/platform/organizations';
    return this.request<PaginatedResponse<PlatformOrganization>>('GET', path, {
      authenticated: true,
    });
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; authenticated: boolean },
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (options.authenticated && this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }

    const init: RequestInit = {
      method,
      headers,
    };
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, init);
    } catch {
      throw new AdminApiError({
        status: 0,
        code: 'NETWORK_ERROR',
        title: 'Network error',
      });
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const apiError = parseProblem(
        parsed,
        response.status,
        response.statusText || 'Request failed',
      );
      if (options.authenticated && apiError.status === 401) {
        this.accessToken = null;
        this.onUnauthorized?.();
      }
      throw apiError;
    }

    return parsed as T;
  }
}
