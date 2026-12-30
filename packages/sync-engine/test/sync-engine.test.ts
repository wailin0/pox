import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PosDatabase,
  appendOperation,
  getMeta,
  runLocalTransaction,
  setMeta,
  uuidv7,
} from '@pos/local-db';
import {
  BackupDecryptError,
  BootstrapRunner,
  FetchSyncTransport,
  SYNC_STATUS,
  SyncEngine,
  SyncTransportError,
  base64UrlToBytes,
  canonicalJson,
  computeBackoffMs,
  computeDisplayedBalance,
  computeDisplayedStock,
  computePinLockoutDelayMs,
  detectClockRollback,
  deviceQuarantineSigningMessage,
  deviceTokenSigningMessage,
  evaluateFreshness,
  evaluateOfflineEntitlement,
  generateDeviceKeyPair,
  getPinLockoutStatus,
  INITIAL_PIN_LOCKOUT_STATE,
  loadPinLockoutState,
  rebaseStateRecord,
  recordPinFailure,
  recordPinSuccess,
  savePinLockoutState,
  selectPushBatch,
  sha256Base64Url,
  type BootstrapCompleteParams,
  type BootstrapPageParams,
  type BootstrapPageResponse,
  type BootstrapStartResponse,
  type DeviceChallengeRequest,
  type DeviceChallengeResponse,
  type DeviceIdentity,
  type DevicePublicKeyJwk,
  type DeviceTokenRequest,
  type DeviceTokenResponse,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type OutboxOperationRecord,
  type PingResult,
  type ProductImageAttachResponse,
  type ProductImageUploadInput,
  type PullChange,
  type PullParams,
  type PullResponse,
  type PushOperationResult,
  type PushRequestPayload,
  type PushResponse,
  type QuarantineUploadRequest,
  type QuarantineUploadResponse,
  type SyncTransport,
  type WireOperationEnvelope,
} from '../src/index.js';

const ORG_ID = '0193a100-0000-7000-8000-000000000001';
const BRANCH_ID = '0193a100-0000-7000-8000-000000000002';
const MEMBER_ID = '0193a100-0000-7000-8000-000000000003';
const DEVICE_ID = '0193a100-0000-7000-8000-000000000004';
const EPOCH_1 = '0193a100-0000-7000-8000-0000000000e1';
const EPOCH_2 = '0193a100-0000-7000-8000-0000000000e2';

const openDbs: Array<{ db: PosDatabase; name: string }> = [];
let dbCounter = 0;

async function createTestDb(): Promise<PosDatabase> {
  dbCounter += 1;
  const name = `pos-sync-test-${Date.now()}-${dbCounter}`;
  const db = new PosDatabase(ORG_ID, { name });
  await db.open();
  await setMeta(db, 'deviceId', DEVICE_ID);
  await setMeta(db, 'branchId', BRANCH_ID);
  await setMeta(db, 'deviceCode', 'D01');
  await setMeta(db, 'syncEpoch', EPOCH_1);
  await setMeta(db, 'bootstrapState', 'READY');
  openDbs.push({ db, name });
  return db;
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const entry = openDbs.pop();
    if (!entry) break;
    entry.db.close();
    await PosDatabase.delete(entry.name);
  }
});

async function createDeviceIdentity(): Promise<{
  identity: DeviceIdentity;
  publicKey: CryptoKey;
  publicKeyJwk: DevicePublicKeyJwk;
}> {
  const { privateKey, publicKey, publicKeyJwk } = await generateDeviceKeyPair();
  return {
    identity: {
      organizationId: ORG_ID,
      deviceId: DEVICE_ID,
      branchId: BRANCH_ID,
      deviceCode: 'D01',
      privateKey,
      publicKeyJwk,
    },
    publicKey,
    publicKeyJwk,
  };
}

async function verifyWebCryptoSignature(
  publicKey: CryptoKey,
  message: string,
  signatureBase64Url: string,
): Promise<boolean> {
  const sig = base64UrlToBytes(signatureBase64Url);
  const sigCopy = new Uint8Array(sig.byteLength);
  sigCopy.set(sig);
  return globalThis.crypto.subtle.verify(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    publicKey,
    sigCopy,
    new TextEncoder().encode(message),
  );
}

// ---------------------------------------------------------------------------
// In-memory fault-injecting mock SyncTransport
// ---------------------------------------------------------------------------

class MockSyncTransport implements SyncTransport {
  reachable = true;
  revoked = false;
  syncEpoch = EPOCH_1;
  serverSeq = 100;
  tokenTtlSec = 900;
  nowMs = Date.parse('2026-12-29T10:00:00.000Z');
  publicKey: CryptoKey | null = null;

  // Fault injection hooks
  dropNextPushResponseAfterCommit = false;
  failNextPushWith401 = false;
  failNextPullWith: SyncTransportError | null = null;
  failBootstrapPageOnceAt: { entity: string; page: number } | null = null;

  // Recorded state & call log
  readonly committedOps = new Map<string, { serverSeq: number; op: WireOperationEnvelope }>();
  readonly quarantinedOps = new Map<string, WireOperationEnvelope>();
  readonly nonces = new Map<string, { purpose: 'TOKEN' | 'QUARANTINE'; used: boolean }>();
  readonly pullChanges: PullChange[] = [];
  bootstrapData: Record<string, Array<Record<string, unknown>>> = {
    products: [{ id: 'p1', name: 'Water', isActive: 1, lastSeq: 100 }],
    productVariants: [{ id: 'v1', productId: 'p1', name: '1L', lastSeq: 100 }],
    productUnits: [{ id: 'pu1', variantId: 'v1', unitId: 'u1', factorMilli: 1000, lastSeq: 100 }],
    productPrices: [
      {
        id: 'pr1',
        variantId: 'v1',
        productUnitId: 'pu1',
        priceType: 'RETAIL',
        amount: 500,
        lastSeq: 100,
      },
    ],
    members: [{ id: MEMBER_ID, status: 'ACTIVE', pinVerifier: 'argon2id$mock', lastSeq: 100 }],
  };
  bootstrapPageSize = 10;

  pushCalls = 0;
  pullCalls = 0;
  tokenCalls = 0;
  quarantineCalls = 0;
  bootstrapStartCalls = 0;
  bootstrapCompleteCalls = 0;
  uploadedImages: ProductImageUploadInput[] = [];
  lastVerifiedQuarantineSignature = false;
  lastVerifiedTokenSignature = false;
  private nonceCounter = 0;
  private bootstrapPageFails = new Set<string>();

  async ping(): Promise<PingResult> {
    if (!this.reachable) return { reachable: false };
    return { reachable: true, serverTime: new Date(this.nowMs).toISOString() };
  }

  async deviceChallenge(request: DeviceChallengeRequest): Promise<DeviceChallengeResponse> {
    this.nonceCounter += 1;
    const nonce = `nonce-${this.nonceCounter}`;
    this.nonces.set(nonce, { purpose: request.purpose, used: false });
    return {
      nonce,
      expiresAt: new Date(this.nowMs + 120_000).toISOString(),
    };
  }

  async deviceToken(request: DeviceTokenRequest): Promise<DeviceTokenResponse> {
    this.tokenCalls += 1;
    const entry = this.nonces.get(request.nonce);
    if (!entry || entry.used || entry.purpose !== 'TOKEN') {
      throw new SyncTransportError({
        status: 401,
        code: 'BAD_SIGNATURE',
        message: 'Invalid nonce',
      });
    }
    if (this.publicKey) {
      const msg = deviceTokenSigningMessage(request.deviceId, request.nonce);
      const ok = await verifyWebCryptoSignature(this.publicKey, msg, request.signature);
      this.lastVerifiedTokenSignature = ok;
      if (!ok) {
        throw new SyncTransportError({ status: 401, code: 'BAD_SIGNATURE', message: 'Bad sig' });
      }
    }
    entry.used = true;
    if (this.revoked) {
      throw new SyncTransportError({
        status: 403,
        code: 'DEVICE_REVOKED',
        message: 'Device revoked',
      });
    }
    return {
      accessToken: `device-jwt-${this.tokenCalls}`,
      expiresIn: this.tokenTtlSec,
      syncEpoch: this.syncEpoch,
      serverTime: new Date(this.nowMs).toISOString(),
    };
  }

  async push(_token: string, request: PushRequestPayload): Promise<PushResponse> {
    this.pushCalls += 1;
    if (this.failNextPushWith401) {
      this.failNextPushWith401 = false;
      throw new SyncTransportError({
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Token expired',
      });
    }
    if (this.revoked) {
      throw new SyncTransportError({
        status: 403,
        code: 'DEVICE_REVOKED',
        message: 'Device revoked',
      });
    }

    const results: PushOperationResult[] = [];
    for (const op of request.operations) {
      const existing = this.committedOps.get(op.opId);
      if (existing) {
        results.push({
          opId: op.opId,
          status: 'DUPLICATE',
          serverSeq: existing.serverSeq,
        });
      } else {
        this.serverSeq += 1;
        this.committedOps.set(op.opId, { serverSeq: this.serverSeq, op });
        results.push({
          opId: op.opId,
          status: 'APPLIED',
          serverSeq: this.serverSeq,
        });
      }
    }

    if (this.dropNextPushResponseAfterCommit) {
      this.dropNextPushResponseAfterCommit = false;
      throw new SyncTransportError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'Connection reset after server commit',
      });
    }

    return {
      serverTime: new Date(this.nowMs).toISOString(),
      syncEpoch: this.syncEpoch,
      results,
    };
  }

  async pull(_token: string, params: PullParams): Promise<PullResponse> {
    this.pullCalls += 1;
    if (this.revoked) {
      throw new SyncTransportError({
        status: 403,
        code: 'DEVICE_REVOKED',
        message: 'Device revoked',
      });
    }
    if (this.failNextPullWith) {
      const err = this.failNextPullWith;
      this.failNextPullWith = null;
      throw err;
    }

    const cursor = params.cursor ?? 0;
    const eligible = this.pullChanges.filter((c) => c.seq > cursor).sort((a, b) => a.seq - b.seq);
    const limit = params.limit ?? 500;
    const slice = eligible.slice(0, limit);
    const nextCursor =
      slice.length > 0 ? slice[slice.length - 1]!.seq : Math.max(cursor, this.serverSeq);
    return {
      serverTime: new Date(this.nowMs).toISOString(),
      syncEpoch: this.syncEpoch,
      nextCursor,
      hasMore: eligible.length > limit,
      changes: slice,
    };
  }

  async bootstrapStart(_token: string): Promise<BootstrapStartResponse> {
    this.bootstrapStartCalls += 1;
    const manifest: Record<string, number> = {};
    for (const [entity, items] of Object.entries(this.bootstrapData)) {
      manifest[entity] = items.length;
    }
    return {
      bootstrapId: `bs-${this.bootstrapStartCalls}`,
      snapshotCursor: this.serverSeq,
      manifest,
      syncEpoch: this.syncEpoch,
    };
  }

  async bootstrapPage(_token: string, params: BootstrapPageParams): Promise<BootstrapPageResponse> {
    const items = this.bootstrapData[params.entity] ?? [];
    const offset = params.pageToken ? Number(params.pageToken) : 0;
    const pageIndex = Math.floor(offset / this.bootstrapPageSize);

    if (
      this.failBootstrapPageOnceAt &&
      this.failBootstrapPageOnceAt.entity === params.entity &&
      this.failBootstrapPageOnceAt.page === pageIndex
    ) {
      const key = `${params.entity}:${pageIndex}`;
      if (!this.bootstrapPageFails.has(key)) {
        this.bootstrapPageFails.add(key);
        throw new SyncTransportError({
          status: 503,
          code: 'TEMPORARY_ERROR',
          message: 'Simulated bootstrap interruption',
        });
      }
    }

    const slice = items.slice(offset, offset + this.bootstrapPageSize);
    const nextOffset = offset + slice.length;
    return {
      items: slice,
      nextPageToken: nextOffset < items.length ? String(nextOffset) : null,
    };
  }

  async bootstrapComplete(_token: string, _params: BootstrapCompleteParams): Promise<void> {
    this.bootstrapCompleteCalls += 1;
  }

  async quarantineUpload(request: QuarantineUploadRequest): Promise<QuarantineUploadResponse> {
    this.quarantineCalls += 1;
    const entry = this.nonces.get(request.nonce);
    if (!entry || entry.used || entry.purpose !== 'QUARANTINE') {
      throw new SyncTransportError({
        status: 401,
        code: 'BAD_SIGNATURE',
        message: 'Invalid nonce',
      });
    }
    if (this.publicKey) {
      const digest = await sha256Base64Url(canonicalJson(request.operations));
      const msg = deviceQuarantineSigningMessage(request.deviceId, request.nonce, digest);
      const ok = await verifyWebCryptoSignature(this.publicKey, msg, request.signature);
      this.lastVerifiedQuarantineSignature = ok;
      if (!ok) {
        throw new SyncTransportError({ status: 401, code: 'BAD_SIGNATURE', message: 'Bad sig' });
      }
    }
    entry.used = true;

    const results = request.operations.map((op) => {
      if (this.committedOps.has(op.opId)) {
        return { opId: op.opId, status: 'ALREADY_APPLIED' as const };
      }
      if (this.quarantinedOps.has(op.opId)) {
        return { opId: op.opId, status: 'ALREADY_QUARANTINED' as const };
      }
      this.quarantinedOps.set(op.opId, op);
      return { opId: op.opId, status: 'QUARANTINED' as const };
    });

    return { results };
  }

  async heartbeat(_token: string, _request: HeartbeatRequest): Promise<HeartbeatResponse> {
    return {
      serverTime: new Date(this.nowMs).toISOString(),
      entitlementToken: null,
    };
  }

  async uploadProductImage(
    _token: string,
    input: ProductImageUploadInput,
  ): Promise<ProductImageAttachResponse> {
    this.uploadedImages.push(input);
    return {
      id: uuidv7(),
      sha256: input.sha256,
      contentType: input.contentType,
      width: input.width,
      height: input.height,
      sortOrder: input.sortOrder,
    };
  }
}

function makeFakeOp(
  deviceSeq: number,
  overrides: Partial<OutboxOperationRecord> = {},
): OutboxOperationRecord {
  const nowIso = '2026-12-29T10:00:00.000Z';
  return {
    opId: uuidv7(),
    deviceSeq,
    type: 'audit.record',
    payloadVersion: 1,
    branchId: BRANCH_ID,
    actorMemberId: MEMBER_ID,
    occurredAt: nowIso,
    payload: { event: 'test.event', details: { n: deviceSeq } },
    status: 'PENDING',
    attemptCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

// ===========================================================================
// 1. Outbox batching, backoff, and causal ordering
// ===========================================================================

describe('Outbox batch selection and backoff', () => {
  it('orders by deviceSeq and enforces the 100-op batch cap', () => {
    const ops: OutboxOperationRecord[] = [];
    for (let seq = 120; seq >= 1; seq -= 1) {
      ops.push(makeFakeOp(seq));
    }
    const batch = selectPushBatch(ops, { nowMs: Date.parse('2026-12-29T10:00:00.000Z') });
    expect(batch).toHaveLength(100);
    expect(batch[0]?.deviceSeq).toBe(1);
    expect(batch[99]?.deviceSeq).toBe(100);
  });

  it('respects 512 KB limit and allows one single op up to 1 MB alone', () => {
    const bigPayload300k = 'x'.repeat(300 * 1024);
    const op1 = makeFakeOp(1, { payload: { event: 'big', details: { blob: bigPayload300k } } });
    const op2 = makeFakeOp(2, { payload: { event: 'big', details: { blob: bigPayload300k } } });
    const batch1 = selectPushBatch([op1, op2]);
    expect(batch1.map((o) => o.deviceSeq)).toEqual([1]);

    const hugePayload650k = 'y'.repeat(650 * 1024);
    const hugeOp = makeFakeOp(1, {
      payload: { event: 'huge', details: { blob: hugePayload650k } },
    });
    const smallOp = makeFakeOp(2);
    const batch2 = selectPushBatch([hugeOp, smallOp]);
    expect(batch2.map((o) => o.deviceSeq)).toEqual([1]);
  });

  it('preserves causal order when oldest PENDING op is waiting on backoff', () => {
    const nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    const op1 = makeFakeOp(1, {
      status: 'PENDING',
      nextAttemptAt: new Date(nowMs + 30_000).toISOString(),
    });
    const op2 = makeFakeOp(2, { status: 'PENDING' });
    expect(selectPushBatch([op1, op2], { nowMs })).toEqual([]);
  });

  it('allows PENDING ops to proceed past BLOCKED and REJECTED rows', () => {
    const nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    const op1 = makeFakeOp(1, { status: 'REJECTED' });
    const op2 = makeFakeOp(2, {
      status: 'BLOCKED',
      nextAttemptAt: new Date(nowMs + 60_000).toISOString(),
    });
    const op3 = makeFakeOp(3, { status: 'PENDING' });
    const op4 = makeFakeOp(4, { status: 'PENDING' });

    const batch = selectPushBatch([op1, op2, op3, op4], { nowMs });
    expect(batch.map((o) => o.deviceSeq)).toEqual([3, 4]);
  });

  it('computes full-jitter exponential backoff capped at 300s', () => {
    expect(computeBackoffMs(0, () => 1)).toBe(1_000);
    expect(computeBackoffMs(3, () => 0.5)).toBe(4_000);
    expect(computeBackoffMs(12, () => 1)).toBe(300_000);
    expect(computeBackoffMs(5, () => 0)).toBe(0);
  });
});

// ===========================================================================
// 2. Scenario U: Lost response after server commit -> DUPLICATE -> exactly once
// ===========================================================================

describe('Scenario U: Lost response after server commit', () => {
  it('blocks pull while outcome is unknown, retries identically, and ACKs on DUPLICATE', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;
    transport.dropNextPushResponseAfterCommit = true;

    let nowMs = transport.nowMs;
    const engine = new SyncEngine({
      db,
      transport,
      identity,
      now: () => nowMs,
      rand: () => 0.5,
    });

    const op = await runLocalTransaction(db, [], async () =>
      appendOperation(db, {
        type: 'audit.record',
        payload: { event: 'sale.marker', details: {} },
        branchId: BRANCH_ID,
        actorMemberId: MEMBER_ID,
        occurredAt: new Date(nowMs).toISOString(),
      }),
    );

    // First cycle: server commits op (seq 101), then connection drops before response arrives.
    const first = await engine.runCycle();
    expect(first.pushedAcked).toBe(0);
    expect(transport.committedOps.size).toBe(1);
    // Rule 1: pull MUST NOT have run while op has unknown outcome!
    expect(transport.pullCalls).toBe(0);
    expect(await engine.hasUnknownOutcomeOps()).toBe(true);

    const afterDrop = (await db.syncOperations.get(op.opId)) as OutboxOperationRecord;
    expect(afterDrop.status).toBe('PENDING');
    expect(afterDrop.sentAt).toBeDefined();
    expect(afterDrop.attemptCount).toBe(1);

    // Advance past backoff and run second cycle -> server returns DUPLICATE with seq 101.
    nowMs += 10_000;
    transport.nowMs = nowMs;
    const second = await engine.runCycle();
    expect(second.pushedAcked).toBe(1);
    expect(transport.committedOps.size).toBe(1); // Applied exactly once!
    expect(transport.pullCalls).toBe(1); // Pull now allowed!

    const afterRetry = (await db.syncOperations.get(op.opId)) as OutboxOperationRecord;
    expect(afterRetry.status).toBe('ACKED');
    expect(afterRetry.resultCode).toBe('DUPLICATE');
    expect(afterRetry.serverSeq).toBe(101);
  });
});

// ===========================================================================
// 3. Scenario Z: Crash while IN_FLIGHT -> recoverInFlight -> resent -> ACKED
// ===========================================================================

describe('Scenario Z: Crash while IN_FLIGHT recovery', () => {
  it('resets IN_FLIGHT to PENDING keeping sentAt, then resends and ACKs', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;

    const engine = new SyncEngine({ db, transport, identity, now: () => transport.nowMs });

    const stuckOp = makeFakeOp(1, {
      status: 'IN_FLIGHT',
      sentAt: '2026-12-29T09:59:00.000Z',
    });
    await db.syncOperations.add(stuckOp);

    expect(await engine.hasUnknownOutcomeOps()).toBe(true);
    const recovered = await engine.recoverInFlight();
    expect(recovered).toBe(1);

    const row = (await db.syncOperations.get(stuckOp.opId)) as OutboxOperationRecord;
    expect(row.status).toBe('PENDING');
    expect(row.sentAt).toBe('2026-12-29T09:59:00.000Z');
    expect(await engine.hasUnknownOutcomeOps()).toBe(true);

    const summary = await engine.runCycle();
    expect(summary.pushedAcked).toBe(1);
    const acked = (await db.syncOperations.get(stuckOp.opId)) as OutboxOperationRecord;
    expect(acked.status).toBe('ACKED');
  });
});

// ===========================================================================
// 4. Scenario AJ: Watermark overlay worked example (SYNC_ENGINE §7)
// ===========================================================================

describe('Scenario AJ: Watermark overlay worked example', () => {
  it('tracks 10(100) -> sell 2 -> ACK 105 (still 8!) -> pull 5(105) -> shows 5', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;
    transport.serverSeq = 104; // Next pushed op will get serverSeq = 105

    const engine = new SyncEngine({ db, transport, identity, now: () => transport.nowMs });

    const invId = 'inv-1';
    const variantId = 'var-1';
    // Step 1: Start at 10 (10_000 milli), lastSeq = 100
    await db.inventory.put({
      id: invId,
      branchId: BRANCH_ID,
      variantId,
      qtyMilli: 10_000,
      serverQtyMilli: 10_000,
      lastSeq: 100,
    });
    await db.syncCheckpoints.put({ stream: 'changes', cursor: 100 });

    const readDisplayedStock = async (): Promise<number> => {
      const inv = await db.inventory.get(invId);
      const movements = await db.inventoryMovements.where('unconfirmed').equals(1).toArray();
      return computeDisplayedStock(
        Number(inv?.serverQtyMilli ?? 0),
        Number(inv?.lastSeq ?? 0),
        movements.map((m) => ({
          quantityDeltaMilli: Number(m.quantityDeltaMilli),
          serverSeq: typeof m.serverSeq === 'number' ? m.serverSeq : null,
        })),
      );
    };

    expect(await readDisplayedStock()).toBe(10_000);

    // Step 2: Sell 2 offline (-2_000 milli)
    const mvId = uuidv7();
    await runLocalTransaction(db, ['inventoryMovements'], async () => {
      const op = await appendOperation(db, {
        type: 'audit.record',
        payload: { event: 'sale.offline', details: { qty: -2000 } },
        branchId: BRANCH_ID,
        actorMemberId: MEMBER_ID,
        occurredAt: new Date(transport.nowMs).toISOString(),
      });
      await db.inventoryMovements.add({
        id: mvId,
        branchId: BRANCH_ID,
        variantId,
        quantityDeltaMilli: -2_000,
        unconfirmed: 1,
        opId: op.opId,
        occurredAt: op.occurredAt,
      });
    });

    expect(await readDisplayedStock()).toBe(8_000);

    // Step 3: Push acknowledged with serverSeq 105, but server inventory row NOT yet pulled
    // (pull returns empty changes for this step, simulating lag before inventory projection arrives).
    await engine.runCycle();
    const mvAfterAck = await db.inventoryMovements.get(mvId);
    expect(mvAfterAck?.serverSeq).toBe(105);
    expect(mvAfterAck?.unconfirmed).toBe(1); // 105 > 100 -> still unconfirmed!
    expect(await readDisplayedStock()).toBe(8_000); // Still shows 8, NOT 10!

    // Step 4: Pull inventory row = 5 (lastSeq 105; another device sold 3)
    transport.pullChanges.push({
      seq: 105,
      entity: 'inventory',
      id: invId,
      action: 'UPSERT',
      data: {
        id: invId,
        branchId: BRANCH_ID,
        variantId,
        qtyMilli: 5_000,
        lastSeq: 105,
      },
    });
    // Reset checkpoint cursor back to 104 so seq 105 is pulled
    await db.syncCheckpoints.put({ stream: 'changes', cursor: 104 });

    await engine.runCycle();
    const mvAfterPull = await db.inventoryMovements.get(mvId);
    expect(mvAfterPull?.unconfirmed).toBe(0); // 105 <= 105 -> confirmed!
    expect(await readDisplayedStock()).toBe(5_000);
  });

  it('computes displayed customer balance using the same watermark rule', () => {
    expect(
      computeDisplayedBalance(50_000, 200, [
        { amount: 10_000, serverSeq: 199 }, // already in serverBalance
        { amount: 5_000, serverSeq: 200 }, // already in serverBalance
        { amount: 7_500, serverSeq: 205 }, // newer than rowLastSeq
        { amount: -2_500, serverSeq: null }, // not yet acked
      ]),
    ).toBe(55_000);
  });
});

// ===========================================================================
// 5. State rebase & lastSeq guard (SYNC_ENGINE §7 Rules 3 & 4)
// ===========================================================================

describe('State record rebase on pull', () => {
  it('merges server update to field A with unresolved local edit to field B', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;
    const nowMs = transport.nowMs;

    const productId = '0193a100-0000-7000-8000-000000000099';
    await db.products.put({
      id: productId,
      name: 'Coke 330ml',
      isActive: true,
      description: 'Original',
      lastSeq: 100,
    });

    // Queue a BLOCKED local product.update (waiting on backoff so it stays unresolved during pull)
    const pendingEdit = makeFakeOp(1, {
      type: 'product.update',
      status: 'BLOCKED',
      entityId: productId,
      nextAttemptAt: new Date(nowMs + 120_000).toISOString(),
      payload: {
        id: productId,
        baseVersion: 1,
        base: { isActive: true, description: 'Original' },
        changes: { isActive: false, description: 'Local note' },
      },
    });
    await db.syncOperations.add(pendingEdit);

    // Server changed `name` at seq 110
    transport.pullChanges.push({
      seq: 110,
      entity: 'product',
      id: productId,
      action: 'UPSERT',
      data: {
        id: productId,
        name: 'Coca-Cola 330ml',
        isActive: true,
        description: 'Original',
        lastSeq: 110,
      },
    });
    // Also inject a stale change at seq 95 that must be ignored (Rule 3)
    transport.pullChanges.push({
      seq: 95,
      entity: 'product',
      id: productId,
      action: 'UPSERT',
      data: { id: productId, name: 'Stale Name', lastSeq: 95 },
    });

    await db.syncCheckpoints.put({ stream: 'changes', cursor: 90 });

    const engine = new SyncEngine({ db, transport, identity, now: () => nowMs });
    await engine.runCycle();

    const merged = await db.products.get(productId);
    expect(merged?.name).toBe('Coca-Cola 330ml'); // from server
    expect(merged?.isActive).toBe(false); // rebased from local pending edit
    expect(merged?.description).toBe('Local note'); // rebased from local pending edit
    expect(merged?.lastSeq).toBe(110);
  });

  it('pure rebaseStateRecord replays multiple edits in deviceSeq order', () => {
    const result = rebaseStateRecord(
      { id: 'p1', name: 'Server Name', isActive: true, description: 'A' },
      [
        {
          type: 'product.update',
          deviceSeq: 20,
          payload: {
            id: 'p1',
            baseVersion: 1,
            base: { description: 'B' },
            changes: { description: 'C' },
          },
        },
        {
          type: 'product.update',
          deviceSeq: 10,
          payload: {
            id: 'p1',
            baseVersion: 1,
            base: { isActive: true, description: 'A' },
            changes: { isActive: false, description: 'B' },
          },
        },
      ],
    );
    expect(result).toEqual({
      id: 'p1',
      name: 'Server Name',
      isActive: false,
      description: 'C',
    });
  });
});

// ===========================================================================
// 6. Scenario AB: Transparent device token auto-renewal
// ===========================================================================

describe('Scenario AB: Device token auto-renewal', () => {
  it('renews expired device token seamlessly via signed challenge without interrupting sync', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;
    transport.tokenTtlSec = 900;

    let nowMs = transport.nowMs;
    const engine = new SyncEngine({ db, transport, identity, now: () => nowMs });

    await engine.runCycle();
    expect(transport.tokenCalls).toBe(1);
    expect(transport.lastVerifiedTokenSignature).toBe(true);

    // Within TTL -> reuses cached token
    nowMs += 300_000;
    transport.nowMs = nowMs;
    await engine.runCycle();
    expect(transport.tokenCalls).toBe(1);

    // Past TTL -> automatically re-authenticates via signed challenge
    nowMs += 700_000;
    transport.nowMs = nowMs;
    await engine.runCycle();
    expect(transport.tokenCalls).toBe(2);
    expect(transport.lastVerifiedTokenSignature).toBe(true);

    // Mid-flight 401 on push -> transparently refreshes and succeeds
    transport.failNextPushWith401 = true;
    await db.syncOperations.add(makeFakeOp(1));
    const summary = await engine.runCycle();
    expect(transport.tokenCalls).toBe(3);
    expect(summary.pushedAcked).toBe(1);
    expect(summary.status.authRequired).toBe(false);
    expect(summary.status.status).toBe(SYNC_STATUS.SYNCED);
  });
});

// ===========================================================================
// 7. Scenario AC: Revocation -> signed quarantine upload -> marks QUARANTINED
// ===========================================================================

describe('Scenario AC: Device revocation and signed quarantine upload', () => {
  it('uploads non-ACKED ops with verified pos-quarantine-v1 signature and locks device', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;

    const engine = new SyncEngine({ db, transport, identity, now: () => transport.nowMs });

    const op1 = makeFakeOp(1, { status: 'PENDING' });
    const op2 = makeFakeOp(2, { status: 'PENDING' });
    const op3 = makeFakeOp(3, {
      status: 'ACKED',
      ackedAt: new Date(transport.nowMs).toISOString(),
    });
    await db.syncOperations.bulkAdd([op1, op2, op3]);

    // Pretend op2 had already been committed on the server before revocation
    transport.committedOps.set(op2.opId, {
      serverSeq: 101,
      op: {
        opId: op2.opId,
        deviceSeq: op2.deviceSeq,
        type: op2.type,
        payloadVersion: op2.payloadVersion,
        branchId: op2.branchId,
        actorMemberId: op2.actorMemberId,
        occurredAt: op2.occurredAt,
        payload: op2.payload,
      },
    });
    transport.revoked = true;

    const summary = await engine.runCycle();
    expect(transport.quarantineCalls).toBe(1);
    expect(transport.lastVerifiedQuarantineSignature).toBe(true);
    expect(summary.quarantinedCount).toBe(2);
    expect(summary.status.status).toBe(SYNC_STATUS.ACCESS_REMOVED);
    expect(summary.status.accessRemoved).toBe(true);

    const row1 = await db.syncOperations.get(op1.opId);
    const row2 = await db.syncOperations.get(op2.opId);
    const row3 = await db.syncOperations.get(op3.opId);
    expect(row1?.status).toBe('QUARANTINED');
    expect(row2?.status).toBe('ACKED'); // ALREADY_APPLIED receipt
    expect(row2?.resultCode).toBe('ALREADY_APPLIED');
    expect(row3?.status).toBe('ACKED'); // Never cleared
  });
});

// ===========================================================================
// 8. Scenario AI: Server restore (syncEpoch change) -> resubmits ACKED ops
// ===========================================================================

describe('Scenario AI: Server restore (syncEpoch mismatch)', () => {
  it('moves retained ACKED ops back to PENDING, resubmits them, and re-bootstraps', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;

    const engine = new SyncEngine({ db, transport, identity, now: () => transport.nowMs });

    // Device previously had an ACKED sale op & confirmed movement under EPOCH_1
    const oldOp = makeFakeOp(1, {
      status: 'ACKED',
      ackedAt: '2026-12-29T08:00:00.000Z',
      serverSeq: 105,
    });
    await db.syncOperations.add(oldOp);
    const mvId = uuidv7();
    await db.inventoryMovements.add({
      id: mvId,
      branchId: BRANCH_ID,
      variantId: 'v1',
      quantityDeltaMilli: -1_000,
      unconfirmed: 0,
      serverSeq: 105,
      opId: oldOp.opId,
      occurredAt: oldOp.occurredAt,
    });

    // Server was restored from backup -> new syncEpoch, lost oldOp, monotonic seq jump
    transport.syncEpoch = EPOCH_2;
    transport.serverSeq = 1_000_000_100;

    const summary = await engine.runCycle();
    expect(summary.pushedAcked).toBe(1);
    expect(summary.rebootstrapTriggered).toBe(true);
    expect(transport.committedOps.has(oldOp.opId)).toBe(true);
    expect(transport.bootstrapStartCalls).toBe(1);
    expect(transport.bootstrapCompleteCalls).toBe(1);
    expect(await getMeta(db, 'syncEpoch')).toBe(EPOCH_2);
    expect(await getMeta(db, 'bootstrapState')).toBe('READY');

    const resubmitted = (await db.syncOperations.get(oldOp.opId)) as OutboxOperationRecord;
    expect(resubmitted.status).toBe('ACKED');
    expect(resubmitted.serverSeq).toBe(1_000_000_101);
  });
});

// ===========================================================================
// 9. 410 CURSOR_EXPIRED -> push first, then re-bootstrap & resumable bootstrap
// ===========================================================================

describe('410 CURSOR_EXPIRED and resumable bootstrap', () => {
  it('pushes pending ops first, then re-bootstraps on 410 CURSOR_EXPIRED', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;
    transport.failNextPullWith = new SyncTransportError({
      status: 410,
      code: 'CURSOR_EXPIRED',
      message: 'Pull cursor older than retention window',
    });

    const engine = new SyncEngine({ db, transport, identity, now: () => transport.nowMs });

    const pending = makeFakeOp(1, { status: 'PENDING' });
    await db.syncOperations.add(pending);
    await db.syncCheckpoints.put({ stream: 'changes', cursor: 5 });

    const summary = await engine.runCycle();
    expect(summary.pushedAcked).toBe(1);
    expect(summary.rebootstrapTriggered).toBe(true);
    expect(transport.bootstrapStartCalls).toBe(1);
    expect(transport.bootstrapCompleteCalls).toBe(1);
    expect(await db.products.count()).toBe(1);
    // Outbox is NEVER cleared on re-bootstrap (Invariant 5)
    expect(await db.syncOperations.get(pending.opId)).toBeDefined();
  });

  it('resumes an interrupted paged bootstrap from saved progress and verifies integrity', async () => {
    const db = await createTestDb();
    await setMeta(db, 'bootstrapState', 'NOT_STARTED');

    const transport = new MockSyncTransport();
    transport.bootstrapPageSize = 1;
    transport.bootstrapData = {
      products: [
        { id: 'p1', name: 'Item 1', lastSeq: 10 },
        { id: 'p2', name: 'Item 2', lastSeq: 10 },
      ],
      productVariants: [
        { id: 'v1', productId: 'p1', name: 'Default', lastSeq: 10 },
        { id: 'v2', productId: 'p2', name: 'Default', lastSeq: 10 },
      ],
      productUnits: [{ id: 'pu1', variantId: 'v1', unitId: 'u1', factorMilli: 1000, lastSeq: 10 }],
      productPrices: [
        {
          id: 'pr1',
          variantId: 'v1',
          productUnitId: 'pu1',
          priceType: 'RETAIL',
          amount: 1000,
          lastSeq: 10,
        },
      ],
      members: [{ id: MEMBER_ID, status: 'ACTIVE', pinVerifier: 'argon2id$ok', lastSeq: 10 }],
    };
    transport.failBootstrapPageOnceAt = { entity: 'products', page: 1 };

    const runner = new BootstrapRunner({
      db,
      transport,
      getAccessToken: async () => 'token-1',
      skipServiceWorkerCheck: true,
    });

    // First attempt fails mid-entity
    await expect(runner.run()).rejects.toThrow('Simulated bootstrap interruption');
    expect(await getMeta(db, 'bootstrapState')).toBe('IN_PROGRESS');
    expect(await db.products.count()).toBe(1);

    // Resume continues from page 1 without restarting bootstrapStart
    const res = await runner.run();
    expect(transport.bootstrapStartCalls).toBe(1);
    expect(transport.bootstrapCompleteCalls).toBe(1);
    expect(await getMeta(db, 'bootstrapState')).toBe('READY');
    expect(await db.products.count()).toBe(2);
    expect(res.counts.products).toBe(2);
  });
});

// ===========================================================================
// 10. Encrypted backup export & decrypt roundtrip
// ===========================================================================

describe('Encrypted backup export and decrypt', () => {
  it('roundtrips unsynced ops, records, and pending uploads, and rejects wrong passphrases', async () => {
    const db = await createTestDb();
    const { identity } = await createDeviceIdentity();
    const transport = new MockSyncTransport();

    const engine = new SyncEngine({
      db,
      transport,
      identity,
      backupPbkdf2Iterations: 1_000, // Fast iterations in unit tests
    });

    const unsyncedOp = makeFakeOp(1, { status: 'PENDING' });
    const ackedOp = makeFakeOp(2, { status: 'ACKED', ackedAt: '2026-12-29T10:00:00.000Z' });
    await db.syncOperations.bulkAdd([unsyncedOp, ackedOp]);

    await db.sales.add({
      id: 'sale-1',
      receiptNumber: 'YGN1-D01-261229-0001',
      total: 5000,
      opId: unsyncedOp.opId,
    });
    await db.pendingUploads.add({
      id: 'up-1',
      productId: 'p1',
      sha256: 'abc123',
      contentType: 'image/webp',
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' }),
      width: 640,
      height: 480,
      sortOrder: 0,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
    });

    // Rejects short passphrases (<10 chars)
    await expect(engine.exportBackup('short')).rejects.toThrow(RangeError);

    const encrypted = await engine.exportBackup('my-strong-shop-passphrase');
    expect(encrypted.header.formatVersion).toBe(1);
    expect(encrypted.header.organizationId).toBe(ORG_ID);
    expect(encrypted.header.deviceId).toBe(DEVICE_ID);
    expect(encrypted.header.cipher).toBe('AES-256-GCM');

    // Correct passphrase decrypts everything
    const decrypted = await engine.decryptBackupFile(encrypted, 'my-strong-shop-passphrase');
    expect(decrypted.operations).toHaveLength(1);
    expect(decrypted.operations[0]?.opId).toBe(unsyncedOp.opId);
    expect(decrypted.records.sales).toHaveLength(1);
    expect(decrypted.pendingUploads).toHaveLength(1);
    expect(decrypted.pendingUploads[0]?.dataBase64).toBe('AQIDBA==');

    // Wrong passphrase fails with BackupDecryptError
    await expect(
      engine.decryptBackupFile(encrypted, 'wrong-passphrase-123'),
    ).rejects.toBeInstanceOf(BackupDecryptError);

    // Tampered header fails AES-GCM AAD authentication
    const tampered = {
      ...encrypted,
      header: { ...encrypted.header, deviceCode: 'D99' },
    };
    await expect(
      engine.decryptBackupFile(tampered, 'my-strong-shop-passphrase'),
    ).rejects.toBeInstanceOf(BackupDecryptError);
  });
});

// ===========================================================================
// 11. Freshness policy, clock rollback, offline entitlements, & PIN lockout
// ===========================================================================

describe('Freshness policy, clock rollback, entitlements, and PIN lockout', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('enforces 14d warn and 30d privileged restriction while never blocking selling', () => {
    const lastSync = Date.parse('2026-12-01T00:00:00.000Z');

    const day10 = evaluateFreshness({ lastSuccessfulSyncAt: lastSync, nowMs: lastSync + 10 * DAY });
    expect(day10.level).toBe('OK');
    expect(day10.sellingAllowed).toBe(true);
    expect(day10.privilegedActionsAllowed).toBe(true);

    const day14 = evaluateFreshness({ lastSuccessfulSyncAt: lastSync, nowMs: lastSync + 14 * DAY });
    expect(day14.level).toBe('WARN');
    expect(day14.sellingAllowed).toBe(true);
    expect(day14.privilegedActionsAllowed).toBe(true);

    const day30 = evaluateFreshness({ lastSuccessfulSyncAt: lastSync, nowMs: lastSync + 30 * DAY });
    expect(day30.level).toBe('RESTRICT_PRIVILEGED');
    expect(day30.sellingAllowed).toBe(true);
    expect(day30.privilegedActionsAllowed).toBe(false);
  });

  it('detects >24h clock rollback and evaluates freshness from the high-water mark', () => {
    const lastSync = Date.parse('2026-12-01T00:00:00.000Z');
    const highWater = lastSync + 31 * DAY;
    // User rolls system clock back by 20 days to try to bypass the 30-day restriction
    const rolledBackNow = lastSync + 11 * DAY;

    const clock = detectClockRollback(rolledBackNow, highWater);
    expect(clock.rolledBack).toBe(true);
    expect(clock.effectiveNowMs).toBe(highWater);

    const freshness = evaluateFreshness({
      lastSuccessfulSyncAt: lastSync,
      nowMs: rolledBackNow,
      highWaterMarkMs: highWater,
    });
    expect(freshness.clockRolledBack).toBe(true);
    expect(freshness.level).toBe('RESTRICT_PRIVILEGED');
    expect(freshness.privilegedActionsAllowed).toBe(false);
    expect(freshness.sellingAllowed).toBe(true);
  });

  it('tracks PIN lockout progression (5 failures -> 30s doubling to 15m) and persists it', async () => {
    expect(computePinLockoutDelayMs(4)).toBe(0);
    expect(computePinLockoutDelayMs(5)).toBe(30_000);
    expect(computePinLockoutDelayMs(6)).toBe(60_000);
    expect(computePinLockoutDelayMs(7)).toBe(120_000);
    expect(computePinLockoutDelayMs(8)).toBe(240_000);
    expect(computePinLockoutDelayMs(9)).toBe(480_000);
    expect(computePinLockoutDelayMs(10)).toBe(900_000);
    expect(computePinLockoutDelayMs(15)).toBe(900_000);

    const db = await createTestDb();
    let state = INITIAL_PIN_LOCKOUT_STATE;
    const t0 = Date.parse('2026-12-29T10:00:00.000Z');

    for (let i = 0; i < 4; i += 1) {
      state = recordPinFailure(state, t0);
      expect(getPinLockoutStatus(state, t0).locked).toBe(false);
    }
    state = recordPinFailure(state, t0); // 5th failure -> 30s lock
    await savePinLockoutState(db, state, MEMBER_ID);

    // Reload from IndexedDB (simulating app restart)
    const reloaded = await loadPinLockoutState(db, MEMBER_ID);
    const lockStatus = getPinLockoutStatus(reloaded, t0 + 10_000);
    expect(lockStatus.locked).toBe(true);
    expect(lockStatus.remainingMs).toBe(20_000);
    expect(getPinLockoutStatus(reloaded, t0 + 30_000).locked).toBe(false);

    const cleared = recordPinSuccess();
    expect(cleared.failedAttempts).toBe(0);
    expect(cleared.lockedUntil).toBeNull();
  });

  it('evaluates offline entitlement JWT validUntil without blocking selling', () => {
    const header = btoa(JSON.stringify({ alg: 'ES256', typ: 'JWT' }));
    const payload = btoa(
      JSON.stringify({
        org: ORG_ID,
        plan: 'PRO',
        entitlements: { 'devices.max': 3, 'reports.profit': true },
        exp: Math.floor(Date.parse('2026-12-31T00:00:00.000Z') / 1000),
      }),
    );
    const fakeJwt = `${header}.${payload}.sig`;

    const valid = evaluateOfflineEntitlement(fakeJwt, Date.parse('2026-12-29T00:00:00.000Z'));
    expect(valid.present).toBe(true);
    expect(valid.expired).toBe(false);
    expect(valid.plan).toBe('PRO');
    expect(valid.premiumAdditionsPaused).toBe(false);
    expect(valid.sellingAllowed).toBe(true);

    const expired = evaluateOfflineEntitlement(fakeJwt, Date.parse('2027-01-02T00:00:00.000Z'));
    expect(expired.expired).toBe(true);
    expect(expired.premiumAdditionsPaused).toBe(true);
    expect(expired.sellingAllowed).toBe(true);
  });
});

// ===========================================================================
// 12. Pruning, pending uploads, PULL_PAUSED/UPGRADE_REQUIRED, & FetchSyncTransport
// ===========================================================================

describe('Pruning, image uploads, special pull codes, and FetchSyncTransport', () => {
  it('prunes ONLY ACKED ops older than 30 days and uploads images only after product ACK', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;

    const nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    transport.nowMs = nowMs;
    const engine = new SyncEngine({ db, transport, identity, now: () => nowMs });

    const oldAcked = makeFakeOp(1, {
      status: 'ACKED',
      ackedAt: new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const recentAcked = makeFakeOp(2, {
      status: 'ACKED',
      ackedAt: new Date(nowMs - 5 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const oldRejected = makeFakeOp(3, {
      status: 'REJECTED',
      createdAt: new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const oldQuarantined = makeFakeOp(4, {
      status: 'QUARANTINED',
      createdAt: new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await db.syncOperations.bulkAdd([oldAcked, recentAcked, oldRejected, oldQuarantined]);

    await db.pendingUploads.add({
      id: 'img-1',
      productId: 'p1',
      sha256: 'deadbeef',
      contentType: 'image/jpeg',
      blob: new Blob([new Uint8Array([9, 8, 7])], { type: 'image/jpeg' }),
      width: 800,
      height: 600,
      sortOrder: 0,
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
    });

    await engine.runCycle();

    expect(await db.syncOperations.get(oldAcked.opId)).toBeUndefined();
    expect(await db.syncOperations.get(recentAcked.opId)).toBeDefined();
    expect(await db.syncOperations.get(oldRejected.opId)).toBeDefined();
    expect(await db.syncOperations.get(oldQuarantined.opId)).toBeDefined();
    expect(transport.uploadedImages).toHaveLength(1);
    expect(await db.pendingUploads.count()).toBe(0);
    expect(await db.productImages.count()).toBe(1);
  });

  it('handles 402 PULL_PAUSED and 426 UPGRADE_REQUIRED while still pushing', async () => {
    const db = await createTestDb();
    const { identity, publicKey } = await createDeviceIdentity();
    const transport = new MockSyncTransport();
    transport.publicKey = publicKey;

    const engine = new SyncEngine({ db, transport, identity, now: () => transport.nowMs });

    await db.syncOperations.add(makeFakeOp(1));
    transport.failNextPullWith = new SyncTransportError({
      status: 402,
      code: 'PULL_PAUSED',
      message: 'Subscription paused pull',
    });
    const r1 = await engine.runCycle();
    expect(r1.pushedAcked).toBe(1);
    expect(r1.status.pullPaused).toBe(true);

    await db.syncOperations.add(makeFakeOp(2));
    transport.failNextPullWith = new SyncTransportError({
      status: 426,
      code: 'UPGRADE_REQUIRED',
      message: 'Client too old',
    });
    const r2 = await engine.runCycle();
    expect(r2.pushedAcked).toBe(1);
    expect(r2.status.upgradeRequired).toBe(true);
  });

  it('FetchSyncTransport sends X-Sync-Protocol: 1, parses RFC 9457 + Retry-After, and pings', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenHeaders.push(headers);

      if (url.endsWith('/v1/health/ping')) {
        return new Response(null, {
          status: 204,
          headers: { Date: 'Tue, 29 Dec 2026 10:00:00 GMT' },
        });
      }
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Too many requests',
          status: 429,
          code: 'RATE_LIMITED',
          requestId: 'req_123',
        }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/problem+json', 'Retry-After': '45' },
        },
      );
    };

    const transport = new FetchSyncTransport({
      baseUrl: 'https://api.example.com/v1',
      fetchImpl: mockFetch,
    });

    const ping = await transport.ping();
    expect(ping.reachable).toBe(true);
    expect(ping.serverTime).toBe('2026-12-29T10:00:00.000Z');
    expect(seenHeaders[0]?.['X-Sync-Protocol']).toBe('1');

    let caught: unknown;
    try {
      await transport.pull('my-token', { cursor: 10, limit: 100 });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(SyncTransportError);
    const err = caught as SyncTransportError;
    expect(err.status).toBe(429);
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.retryAfterSec).toBe(45);
    expect(err.requestId).toBe('req_123');
    expect(seenHeaders[1]?.Authorization).toBe('Bearer my-token');
    expect(seenHeaders[1]?.['X-Sync-Protocol']).toBe('1');
  });
});
