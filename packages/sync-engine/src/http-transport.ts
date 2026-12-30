/**
 * Concrete Fetch-based SyncTransport implementation (API_SPECIFICATION.md §9,
 * SYNC_ENGINE.md §3).
 */
import {
  SyncTransportError,
  type BootstrapCompleteParams,
  type BootstrapPageParams,
  type BootstrapPageResponse,
  type BootstrapStartResponse,
  type DeviceChallengeRequest,
  type DeviceChallengeResponse,
  type DeviceTokenRequest,
  type DeviceTokenResponse,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type PingResult,
  type ProductImageAttachResponse,
  type ProductImageUploadInput,
  type PullParams,
  type PullResponse,
  type PushRequestPayload,
  type PushResponse,
  type QuarantineUploadRequest,
  type QuarantineUploadResponse,
  type SyncTransport,
} from './types.js';

export const SYNC_PROTOCOL_HEADER = 'X-Sync-Protocol';
export const SYNC_PROTOCOL_VERSION = '1';
export const DEFAULT_PING_TIMEOUT_MS = 5_000;

export interface FetchSyncTransportOptions {
  /** Base API URL, e.g. `https://api.example.com` or `https://api.example.com/v1`. */
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly pingTimeoutMs?: number;
  readonly protocolVersion?: string;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed;
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return undefined;
}

interface ProblemJsonBody {
  readonly code?: unknown;
  readonly title?: unknown;
  readonly detail?: unknown;
  readonly requestId?: unknown;
}

async function toTransportError(response: Response): Promise<SyncTransportError> {
  let code = `HTTP_${response.status}`;
  let message = response.statusText || `Request failed with status ${response.status}`;
  let requestId: string | undefined;

  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('json')) {
      const body = (await response.json()) as ProblemJsonBody;
      if (typeof body.code === 'string' && body.code.length > 0) {
        code = body.code;
      }
      if (typeof body.detail === 'string' && body.detail.length > 0) {
        message = body.detail;
      } else if (typeof body.title === 'string' && body.title.length > 0) {
        message = body.title;
      }
      if (typeof body.requestId === 'string' && body.requestId.length > 0) {
        requestId = body.requestId;
      }
    }
  } catch {
    // Ignore unparseable error bodies; status code is preserved.
  }

  const retryAfterSec = parseRetryAfterSeconds(response.headers.get('retry-after'));
  return new SyncTransportError({
    status: response.status,
    code,
    message,
    ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
  });
}

export class FetchSyncTransport implements SyncTransport {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly pingTimeoutMs: number;
  private readonly protocolVersion: string;

  constructor(options: FetchSyncTransportOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.pingTimeoutMs = options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
    this.protocolVersion = options.protocolVersion ?? SYNC_PROTOCOL_VERSION;
  }

  private url(path: string): string {
    return `${this.baseUrl}/v1${path}`;
  }

  private buildHeaders(token?: string, hasJsonBody = false): Record<string, string> {
    const headers: Record<string, string> = {
      [SYNC_PROTOCOL_HEADER]: this.protocolVersion,
      Accept: 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (hasJsonBody) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    options: { readonly token?: string; readonly body?: unknown } = {},
  ): Promise<T> {
    const hasBody = options.body !== undefined;
    let response: Response;
    try {
      const init: RequestInit = {
        method,
        headers: this.buildHeaders(options.token, hasBody),
      };
      if (hasBody) {
        init.body = JSON.stringify(options.body);
      }
      response = await this.fetchFn(this.url(path), init);
    } catch (error) {
      throw new SyncTransportError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Network request failed',
        cause: error,
      });
    }

    if (!response.ok) {
      throw await toTransportError(response);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  async ping(signal?: AbortSignal): Promise<PingResult> {
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    if (signal) {
      if (signal.aborted) {
        return { reachable: false };
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.pingTimeoutMs);

    try {
      const response = await this.fetchFn(this.url('/health/ping'), {
        method: 'GET',
        headers: { [SYNC_PROTOCOL_HEADER]: this.protocolVersion },
        signal: controller.signal,
      });
      if (!response.ok) {
        return { reachable: false };
      }
      const dateHeader = response.headers.get('date');
      if (dateHeader) {
        const parsedMs = Date.parse(dateHeader);
        if (Number.isFinite(parsedMs)) {
          return { reachable: true, serverTime: new Date(parsedMs).toISOString() };
        }
      }
      return { reachable: true };
    } catch {
      return { reachable: false };
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async deviceChallenge(request: DeviceChallengeRequest): Promise<DeviceChallengeResponse> {
    return this.requestJson<DeviceChallengeResponse>('POST', '/auth/device-challenge', {
      body: request,
    });
  }

  async deviceToken(request: DeviceTokenRequest): Promise<DeviceTokenResponse> {
    return this.requestJson<DeviceTokenResponse>('POST', '/auth/device-token', {
      body: request,
    });
  }

  async push(token: string, request: PushRequestPayload): Promise<PushResponse> {
    return this.requestJson<PushResponse>('POST', '/sync/push', {
      token,
      body: request,
    });
  }

  async pull(token: string, params: PullParams): Promise<PullResponse> {
    const search = new URLSearchParams();
    if (params.cursor !== null) {
      search.set('cursor', String(params.cursor));
    }
    if (params.limit !== undefined) {
      search.set('limit', String(params.limit));
    }
    const qs = search.toString();
    return this.requestJson<PullResponse>('GET', `/sync/pull${qs ? `?${qs}` : ''}`, {
      token,
    });
  }

  async bootstrapStart(token: string): Promise<BootstrapStartResponse> {
    return this.requestJson<BootstrapStartResponse>('POST', '/sync/bootstrap', { token });
  }

  async bootstrapPage(token: string, params: BootstrapPageParams): Promise<BootstrapPageResponse> {
    const search = new URLSearchParams();
    if (params.pageToken) {
      search.set('pageToken', params.pageToken);
    }
    const qs = search.toString();
    const path = `/sync/bootstrap/${encodeURIComponent(params.bootstrapId)}/${encodeURIComponent(params.entity)}${qs ? `?${qs}` : ''}`;
    return this.requestJson<BootstrapPageResponse>('GET', path, { token });
  }

  async bootstrapComplete(token: string, params: BootstrapCompleteParams): Promise<void> {
    await this.requestJson<void>(
      'POST',
      `/sync/bootstrap/${encodeURIComponent(params.bootstrapId)}/complete`,
      {
        token,
        body: { counts: params.counts },
      },
    );
  }

  async quarantineUpload(request: QuarantineUploadRequest): Promise<QuarantineUploadResponse> {
    return this.requestJson<QuarantineUploadResponse>('POST', '/sync/quarantine', {
      body: request,
    });
  }

  async heartbeat(token: string, request: HeartbeatRequest): Promise<HeartbeatResponse> {
    return this.requestJson<HeartbeatResponse>('POST', '/devices/me/heartbeat', {
      token,
      body: request,
    });
  }

  async uploadProductImage(
    token: string,
    input: ProductImageUploadInput,
  ): Promise<ProductImageAttachResponse> {
    const productPath = `/products/${encodeURIComponent(input.productId)}/images`;
    const uploadUrlResp = await this.requestJson<{
      readonly url: string;
      readonly objectKey: string;
      readonly expiresAt: string;
    }>('POST', `${productPath}/upload-url`, {
      token,
      body: {
        contentType: input.contentType,
        sha256: input.sha256,
        size: input.blob.size,
        ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
      },
    });

    let putResponse: Response;
    try {
      putResponse = await this.fetchFn(uploadUrlResp.url, {
        method: 'PUT',
        headers: { 'Content-Type': input.contentType },
        body: input.blob,
      });
    } catch (error) {
      throw new SyncTransportError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Image upload PUT failed',
        cause: error,
      });
    }
    if (!putResponse.ok) {
      throw await toTransportError(putResponse);
    }

    return this.requestJson<ProductImageAttachResponse>('POST', productPath, {
      token,
      body: {
        objectKey: uploadUrlResp.objectKey,
        sha256: input.sha256,
        width: input.width,
        height: input.height,
        sortOrder: input.sortOrder,
        ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
      },
    });
  }
}
