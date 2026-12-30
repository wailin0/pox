import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminApiClient,
  AdminApiError,
  type PlatformOrganization,
  type PlatformPayment,
} from '../src/api/client';
import { App } from '../src/App';
import { LoginScreen } from '../src/screens/LoginScreen';
import { OrganizationsScreen } from '../src/screens/OrganizationsScreen';
import { PaymentsQueueScreen } from '../src/screens/PaymentsQueueScreen';

const SAMPLE_PAYMENTS: PlatformPayment[] = [
  {
    id: '01930000-0000-7000-8000-000000000001',
    organizationId: '01930000-0000-7000-8000-000000000101',
    organizationName: 'Shwe Mart Yangon',
    planCode: 'PRO',
    planName: 'Pro',
    months: 3,
    method: 'KBZPAY',
    amount: 55000,
    expectedAmount: 59700,
    transactionRef: 'KBZ-20261229-9981',
    proofObjectKey: 'org/01930000-0000-7000-8000-000000000101/payments/proof-1.png',
    status: 'PENDING_REVIEW',
    rejectReason: null,
    reviewedAt: null,
    createdAt: '2026-12-29T04:15:00Z',
  },
  {
    id: '01930000-0000-7000-8000-000000000002',
    organizationId: '01930000-0000-7000-8000-000000000102',
    organizationName: 'Mandalay Fresh Grocer',
    planCode: 'BUSINESS',
    planName: 'Business',
    months: 12,
    method: 'BANK_TRANSFER',
    amount: 499000,
    expectedAmount: 499000,
    transactionRef: 'KBZBANK-20261228-4410',
    proofObjectKey: 'org/01930000-0000-7000-8000-000000000102/payments/proof-2.pdf',
    status: 'APPROVED',
    rejectReason: null,
    reviewedAt: '2026-12-28T09:00:00Z',
    createdAt: '2026-12-28T07:30:00Z',
  },
];

const SAMPLE_ORGANIZATIONS: PlatformOrganization[] = [
  {
    id: '01930000-0000-7000-8000-000000000101',
    name: 'Shwe Mart Yangon',
    currencyCode: 'MMK',
    status: 'ACTIVE',
    planCode: 'PRO',
    subscriptionStatus: 'ACTIVE',
    periodEnd: '2027-03-29T00:00:00Z',
    createdAt: '2026-06-01T02:00:00Z',
  },
  {
    id: '01930000-0000-7000-8000-000000000102',
    name: 'Mandalay Fresh Grocer',
    currencyCode: 'MMK',
    status: 'ACTIVE',
    planCode: 'FREE',
    subscriptionStatus: 'TRIALING',
    periodEnd: '2027-01-12T00:00:00Z',
    createdAt: '2026-12-29T02:00:00Z',
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('LoginScreen SSR rendering', () => {
  it('renders cleanly in English with email, password, and 6-digit TOTP fields', () => {
    const html = renderToStaticMarkup(
      createElement(LoginScreen, {
        locale: 'en',
        onLocaleChange: () => {},
        onLogin: async () => {},
      }),
    );

    expect(html).toContain('Platform Administration');
    expect(html).toContain('Operator email');
    expect(html).toContain('Password');
    expect(html).toContain('6-digit TOTP code');
    expect(html).toContain('name="totp"');
    expect(html).toContain('maxLength="6"');
  });

  it('renders cleanly in Burmese', () => {
    const html = renderToStaticMarkup(
      createElement(LoginScreen, {
        locale: 'my',
        onLocaleChange: () => {},
        onLogin: async () => {},
      }),
    );

    expect(html).toContain('စနစ်စီမံခန့်ခွဲမှု');
    expect(html).toContain('စီမံခန့်ခွဲသူ အီးမေးလ်');
    expect(html).toContain('ဂဏန်း ၆ လုံး TOTP ကုဒ်');
  });

  it('renders RFC 9457 INVALID_CREDENTIALS and LOCKED errors in en and my', () => {
    const invalidEn = renderToStaticMarkup(
      createElement(LoginScreen, {
        locale: 'en',
        onLocaleChange: () => {},
        onLogin: async () => {},
        initialError: { code: 'INVALID_CREDENTIALS', requestId: 'req_01JTEST' },
      }),
    );
    expect(invalidEn).toContain('Incorrect email, password, or PIN.');
    expect(invalidEn).toContain('req_01JTEST');

    const lockedMy = renderToStaticMarkup(
      createElement(LoginScreen, {
        locale: 'my',
        onLocaleChange: () => {},
        onLogin: async () => {},
        initialError: { code: 'LOCKED' },
      }),
    );
    expect(lockedMy).toContain('data-error-code="LOCKED"');
    expect(lockedMy).toContain('ခေတ္တပိတ်ထားပါသည်');
  });
});

describe('PaymentsQueueScreen SSR rendering', () => {
  it('renders payment queue, mismatch highlight, and review modal in English', () => {
    const html = renderToStaticMarkup(
      createElement(PaymentsQueueScreen, {
        locale: 'en',
        payments: SAMPLE_PAYMENTS,
        statusFilter: 'PENDING_REVIEW',
        onStatusFilterChange: () => {},
        onRefresh: () => {},
        onApprove: async () => {},
        onReject: async () => {},
        initialSelectedPaymentId: SAMPLE_PAYMENTS[0]?.id,
      }),
    );

    expect(html).toContain('Manual Payment Queue');
    expect(html).toContain('Shwe Mart Yangon');
    expect(html).toContain('KBZ-20261229-9981');
    expect(html).toContain('KBZPay');
    expect(html).toContain('55,000 Ks');
    expect(html).toContain('59,700 Ks');
    expect(html).toContain('Amount mismatch');
    expect(html).toContain('admin-amount-mismatch');
    expect(html).toContain('org/01930000-0000-7000-8000-000000000101/payments/proof-1.png');
    expect(html).toContain('I verified the funds in the actual bank/wallet account');
    expect(html).toContain('Approve payment');
    expect(html).toContain('Reject payment');
  });

  it('renders payment queue and review modal in Burmese', () => {
    const html = renderToStaticMarkup(
      createElement(PaymentsQueueScreen, {
        locale: 'my',
        payments: SAMPLE_PAYMENTS,
        statusFilter: 'ALL',
        onStatusFilterChange: () => {},
        onRefresh: () => {},
        onApprove: async () => {},
        onReject: async () => {},
        initialSelectedPaymentId: SAMPLE_PAYMENTS[0]?.id,
      }),
    );

    expect(html).toContain('ငွေလွှဲပြေစာ စစ်ဆေးမှုစာရင်း');
    expect(html).toContain('ဘဏ်လွှဲ');
    expect(html).toContain('ငွေပမာဏ မကိုက်ညီပါ');
    expect(html).toContain('ဘဏ် သို့မဟုတ် ဝေါလက်အကောင့်အတွင်း ငွေအမှန်ဝင်ရောက်ကြောင်း စစ်ဆေးပြီးပါပြီ');
    expect(html).toContain('ငွေပေးချေမှုအတည်ပြုမည်');
    expect(html).toContain('ငွေပေးချေမှုငြင်းပယ်မည်');
  });
});

describe('OrganizationsScreen SSR rendering', () => {
  it('renders tenant organizations table and supports search filtering in en and my', () => {
    const htmlEn = renderToStaticMarkup(
      createElement(OrganizationsScreen, {
        locale: 'en',
        organizations: SAMPLE_ORGANIZATIONS,
        onRefresh: () => {},
      }),
    );

    expect(htmlEn).toContain('Tenant Organizations');
    expect(htmlEn).toContain('Shwe Mart Yangon');
    expect(htmlEn).toContain('Mandalay Fresh Grocer');
    expect(htmlEn).toContain('PRO');
    expect(htmlEn).toContain('MMK');
    expect(htmlEn).toContain('Free trial');
    expect(htmlEn).toContain('Active');

    const filteredEn = renderToStaticMarkup(
      createElement(OrganizationsScreen, {
        locale: 'en',
        organizations: SAMPLE_ORGANIZATIONS,
        onRefresh: () => {},
        initialSearchQuery: 'Mandalay',
      }),
    );
    expect(filteredEn).toContain('Mandalay Fresh Grocer');
    expect(filteredEn).not.toContain('Shwe Mart Yangon');

    const htmlMy = renderToStaticMarkup(
      createElement(OrganizationsScreen, {
        locale: 'my',
        organizations: SAMPLE_ORGANIZATIONS,
        onRefresh: () => {},
      }),
    );
    expect(htmlMy).toContain('လုပ်ငန်းအဖွဲ့အစည်းများ');
    expect(htmlMy).toContain('အစမ်းသုံးကာလ');
    expect(htmlMy).toContain('အသုံးပြုနေဆဲ');
  });

  it('renders App shell cleanly when unauthenticated and authenticated', () => {
    const unauthClient = new AdminApiClient({ fetchImpl: vi.fn<typeof fetch>() });
    const loginHtml = renderToStaticMarkup(
      createElement(App, { apiClient: unauthClient, initialLocale: 'en' }),
    );
    expect(loginHtml).toContain('Sign in to console');

    const authClient = new AdminApiClient({ fetchImpl: vi.fn<typeof fetch>() });
    authClient.setToken('mem-token-123');
    const consoleHtml = renderToStaticMarkup(
      createElement(App, { apiClient: authClient, initialLocale: 'my' }),
    );
    expect(consoleHtml).toContain('ငွေပေးချေမှုစစ်ဆေးခြင်း');
    expect(consoleHtml).toContain('လုပ်ငန်းအဖွဲ့အစည်းများ');
    expect(consoleHtml).toContain('ထွက်မည်');
  });
});

describe('AdminApiClient', () => {
  it('logs in, stores token in memory only, and calls platform endpoints with Bearer auth', async () => {
    const calls: Array<{
      url: string;
      method: string;
      headers: HeadersInit | undefined;
      body: string | undefined;
    }> = [];

    const fetchStub: typeof fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url === '/v1/platform/auth/login') {
        return jsonResponse({ accessToken: 'platform-jwt-token' }, 200);
      }
      if (url.startsWith('/v1/platform/payments?status=PENDING_REVIEW')) {
        return jsonResponse({ items: [SAMPLE_PAYMENTS[0]], nextCursor: null }, 200);
      }
      if (url === '/v1/platform/payments') {
        return jsonResponse({ items: SAMPLE_PAYMENTS, nextCursor: null }, 200);
      }
      if (url === '/v1/platform/payments/pay-1/approve') {
        return jsonResponse(
          {
            id: 'pay-1',
            status: 'APPROVED',
            reviewedAt: '2026-12-29T10:00:00Z',
            newPeriodEnd: '2027-03-29T10:00:00Z',
          },
          200,
        );
      }
      if (url === '/v1/platform/payments/pay-2/reject') {
        return jsonResponse(
          {
            id: 'pay-2',
            status: 'REJECTED',
            rejectReason: 'Funds not received',
            reviewedAt: '2026-12-29T10:05:00Z',
          },
          200,
        );
      }
      if (url === '/v1/platform/organizations') {
        return jsonResponse({ items: SAMPLE_ORGANIZATIONS, nextCursor: null }, 200);
      }
      return jsonResponse({ code: 'NOT_FOUND', title: 'Not found', status: 404 }, 404);
    });

    const client = new AdminApiClient({ fetchImpl: fetchStub });
    expect(client.isAuthenticated()).toBe(false);

    const loginRes = await client.login({
      email: ' ops@pos.mm ',
      password: 'strong-password',
      totp: '123456',
    });
    expect(loginRes.accessToken).toBe('platform-jwt-token');
    expect(client.getToken()).toBe('platform-jwt-token');
    expect(client.isAuthenticated()).toBe(true);
    expect(calls[0]?.body).toBe(
      JSON.stringify({ email: 'ops@pos.mm', password: 'strong-password', totp: '123456' }),
    );

    const pending = await client.listPayments({ status: 'PENDING_REVIEW' });
    expect(pending.items).toHaveLength(1);
    expect((calls[1]?.headers as Record<string, string>)?.Authorization).toBe(
      'Bearer platform-jwt-token',
    );

    const all = await client.listPayments({ status: 'ALL' });
    expect(all.items).toHaveLength(2);
    expect(calls[2]?.url).toBe('/v1/platform/payments');

    const approved = await client.approvePayment('pay-1');
    expect(approved.status).toBe('APPROVED');
    expect(calls[3]?.method).toBe('POST');

    const rejected = await client.rejectPayment('pay-2', '  Funds not received  ');
    expect(rejected.status).toBe('REJECTED');
    expect(calls[4]?.body).toBe(JSON.stringify({ reason: 'Funds not received' }));

    const orgs = await client.listOrganizations();
    expect(orgs.items).toHaveLength(2);
    expect(calls[5]?.url).toBe('/v1/platform/organizations');

    client.clearToken();
    expect(client.getToken()).toBeNull();
    expect(client.isAuthenticated()).toBe(false);
  });

  it('parses RFC 9457 error responses and handles 401 unauthorized and network failures', async () => {
    const onUnauthorized = vi.fn();

    const fetchStub: typeof fetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === '/v1/platform/auth/login') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Account locked',
            status: 423,
            code: 'LOCKED',
            requestId: 'req_01JLOCK',
          },
          423,
        );
      }
      if (url === '/v1/platform/payments/pay-1/approve') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Already reviewed',
            status: 409,
            code: 'ALREADY_REVIEWED',
            requestId: 'req_01JCONFLICT',
          },
          409,
        );
      }
      if (url === '/v1/platform/organizations') {
        return jsonResponse(
          {
            type: 'about:blank',
            title: 'Unauthenticated',
            status: 401,
            code: 'UNAUTHENTICATED',
          },
          401,
        );
      }
      throw new TypeError('Failed to fetch');
    });

    const client = new AdminApiClient({ fetchImpl: fetchStub, onUnauthorized });

    await expect(
      client.login({ email: 'ops@pos.mm', password: 'bad', totp: '000000' }),
    ).rejects.toMatchObject({
      name: 'AdminApiError',
      status: 423,
      code: 'LOCKED',
      requestId: 'req_01JLOCK',
    });

    client.setToken('valid-token');
    await expect(client.approvePayment('pay-1')).rejects.toBeInstanceOf(AdminApiError);
    await expect(client.approvePayment('pay-1')).rejects.toMatchObject({
      status: 409,
      code: 'ALREADY_REVIEWED',
    });

    await expect(client.listOrganizations()).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(client.getToken()).toBeNull();

    await expect(client.listPayments()).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
    });
  });
});
