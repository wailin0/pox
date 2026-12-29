import { describe, expect, it } from 'vitest';
import {
  CONFLICT_TYPES,
  DEFERRED_OPERATION_TYPES,
  FIXED_SETTING_KEYS,
  OPERATION_PAYLOAD_SCHEMAS,
  OPERATION_TYPES,
  SETTING_DEFAULTS,
  SYNC_LIMITS,
  discountLimitRoleId,
  isSettingKey,
  operationEnvelopeSchema,
  parseSettingValue,
  pushRequestSchema,
  settingsUpdatePayloadSchema,
  type OperationEnvelope,
} from '../src/index.js';

const uuid = (n: number): string => {
  const hex = n.toString(16).padStart(12, '0');
  return `01936f5c-8a10-7000-8000-${hex}`;
};

const now = '2026-12-29T04:12:09.114Z';

const saleItem = {
  id: uuid(101),
  saleId: uuid(100),
  lineNo: 1,
  variantId: uuid(201),
  productUnitId: uuid(301),
  productName: 'Coffee',
  variantName: '500g',
  unitName: 'bag',
  unitFactorMilli: 1000,
  qtyMilli: 2000,
  unitPrice: 5000,
  grossAmount: 10000,
  discountAmount: 500,
  orderDiscountShare: 100,
  taxRateBp: 500,
  taxInclusive: false,
  taxAmount: 470,
  netTotal: 9870,
};

const saleEnvelope = (): OperationEnvelope => ({
  opId: uuid(1),
  deviceSeq: 1,
  payloadVersion: 1,
  branchId: uuid(2),
  actorMemberId: uuid(3),
  occurredAt: now,
  type: 'sale.complete',
  payload: {
    sale: {
      id: uuid(100),
      receiptNumber: 'R-20261229-0001',
      businessDate: '2026-12-29',
      priceType: 'RETAIL',
      currencyCode: 'MMK',
      currencyExponent: 0,
      subtotal: 10000,
      lineDiscountTotal: 500,
      orderDiscountTotal: 100,
      taxTotal: 470,
      taxAdded: 470,
      roundingAmount: 0,
      total: 9870,
      paidTotal: 9870,
      creditAmount: 0,
      receiptSnapshot: { shopName: 'Shop', cashier: 'Aung' },
    },
    items: [saleItem],
    discounts: [
      {
        id: uuid(401),
        saleId: uuid(100),
        saleItemId: uuid(101),
        kind: 'PERCENT',
        value: 500,
        amount: 500,
        limitBp: 2000,
      },
      {
        id: uuid(402),
        saleId: uuid(100),
        kind: 'AMOUNT',
        value: 100,
        amount: 100,
        limitBp: 2000,
      },
    ],
    payments: [
      {
        id: uuid(501),
        saleId: uuid(100),
        method: 'CASH',
        amount: 9870,
        tendered: 10000,
        changeGiven: 130,
        verificationStatus: 'NOT_REQUIRED',
      },
    ],
    movementIds: [{ saleItemId: uuid(101), movementId: uuid(601) }],
    cashMovementId: uuid(701),
  },
});

describe('operation catalogue', () => {
  it('covers every SYNC_ENGINE §1.1 operation except the two post-MVP transfer operations', () => {
    expect(OPERATION_TYPES).toHaveLength(39);
    expect(OPERATION_TYPES).not.toContain('transfer.send');
    expect(OPERATION_TYPES).not.toContain('transfer.receive');
    expect(DEFERRED_OPERATION_TYPES).toEqual(['transfer.send', 'transfer.receive']);
    for (const type of OPERATION_TYPES) {
      expect(OPERATION_PAYLOAD_SCHEMAS[type]).toBeDefined();
    }
  });

  it('accepts a valid sale.complete envelope', () => {
    const result = operationEnvelopeSchema.safeParse(saleEnvelope());
    expect(result.success).toBe(true);
  });

  it('rejects unknown envelope fields and bad references', () => {
    const withExtra = { ...saleEnvelope(), organizationId: uuid(9) };
    expect(operationEnvelopeSchema.safeParse(withExtra).success).toBe(false);
    const badTime = { ...saleEnvelope(), occurredAt: '2026-12-29T11:00:00+06:30' };
    expect(operationEnvelopeSchema.safeParse(badTime).success).toBe(false);
    const badSeq = { ...saleEnvelope(), deviceSeq: 0 };
    expect(operationEnvelopeSchema.safeParse(badSeq).success).toBe(false);
    const wrongVersion = { ...saleEnvelope(), payloadVersion: 2 };
    expect(operationEnvelopeSchema.safeParse(wrongVersion).success).toBe(false);
  });

  it('rejects money that is not a safe integer', () => {
    const envelope = saleEnvelope();
    const bad = {
      ...envelope,
      payload: {
        ...envelope.payload,
        items: [{ ...saleItem, unitPrice: 5000.5 }],
      },
    };
    expect(operationEnvelopeSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects percent discounts above 10000 bp and zero-quantity lines', () => {
    const envelope = saleEnvelope();
    const badDiscount = {
      ...envelope,
      payload: {
        ...envelope.payload,
        discounts: [
          {
            id: uuid(401),
            saleId: uuid(100),
            kind: 'PERCENT',
            value: 10_001,
            amount: 1,
            limitBp: 10_000,
          },
        ],
      },
    };
    expect(operationEnvelopeSchema.safeParse(badDiscount).success).toBe(false);

    const zeroQty = {
      ...envelope,
      payload: { ...envelope.payload, items: [{ ...saleItem, qtyMilli: 0 }] },
    };
    expect(operationEnvelopeSchema.safeParse(zeroQty).success).toBe(false);
  });

  it('rejects a sale with no lines', () => {
    const envelope = saleEnvelope();
    const empty = { ...envelope, payload: { ...envelope.payload, items: [] } };
    expect(operationEnvelopeSchema.safeParse(empty).success).toBe(false);
  });

  it('enforces push batch bounds (SYNC_LIMITS)', () => {
    const make = (count: number) => ({
      batchId: uuid(900),
      syncEpoch: uuid(901),
      operations: Array.from({ length: count }, (_, index) => {
        const envelope = saleEnvelope();
        return { ...envelope, opId: uuid(1000 + index), deviceSeq: index + 1 };
      }),
    });
    expect(pushRequestSchema.safeParse(make(1)).success).toBe(true);
    expect(pushRequestSchema.safeParse(make(SYNC_LIMITS.pushBatchOperations)).success).toBe(true);
    expect(pushRequestSchema.safeParse(make(SYNC_LIMITS.pushBatchOperations + 1)).success).toBe(
      false,
    );
    expect(pushRequestSchema.safeParse(make(0)).success).toBe(false);
  });

  describe('state operations (*.update / *.delete)', () => {
    const update = {
      opId: uuid(10),
      deviceSeq: 2,
      payloadVersion: 1,
      branchId: uuid(2),
      actorMemberId: uuid(3),
      occurredAt: now,
      type: 'customer.update',
      payload: {
        id: uuid(200),
        baseVersion: 3,
        base: { name: 'Daw Hla', phone: null, creditLimit: 0 },
        changes: { name: 'Daw Hla', phone: '+95912345678', creditLimit: 50000 },
      },
    };

    it('accepts matching base and changes keys', () => {
      expect(operationEnvelopeSchema.safeParse(update).success).toBe(true);
    });

    it('rejects base and changes with different keys', () => {
      const mismatch = {
        ...update,
        payload: { ...update.payload, base: { name: 'Daw Hla' }, changes: { phone: null } },
      };
      expect(operationEnvelopeSchema.safeParse(mismatch).success).toBe(false);
    });

    it('rejects empty changes and non-positive baseVersion', () => {
      const empty = { ...update, payload: { ...update.payload, base: {}, changes: {} } };
      expect(operationEnvelopeSchema.safeParse(empty).success).toBe(false);
      const zero = { ...update, payload: { ...update.payload, baseVersion: 0 } };
      expect(operationEnvelopeSchema.safeParse(zero).success).toBe(false);
    });

    it('requires baseVersion on delete tombstones', () => {
      const del = {
        ...update,
        type: 'customer.delete',
        payload: { id: uuid(200), baseVersion: 3 },
      };
      expect(operationEnvelopeSchema.safeParse(del).success).toBe(true);
      expect(
        operationEnvelopeSchema.safeParse({ ...del, payload: { id: uuid(200) } }).success,
      ).toBe(false);
    });
  });

  it('handles cashSession, purchase.receive and settings.update shapes', () => {
    const base = {
      opId: uuid(20),
      deviceSeq: 5,
      payloadVersion: 1,
      branchId: uuid(2),
      actorMemberId: uuid(3),
      occurredAt: now,
    };

    const open = {
      ...base,
      type: 'cashSession.open',
      payload: { session: { id: uuid(30), openingFloat: 50000 }, cashMovementId: uuid(31) },
    };
    expect(operationEnvelopeSchema.safeParse(open).success).toBe(true);

    const close = {
      ...base,
      type: 'cashSession.close',
      payload: { sessionId: uuid(30), countedAmount: 90000, expectedAmount: 90000, difference: 0 },
    };
    expect(operationEnvelopeSchema.safeParse(close).success).toBe(true);

    const receive = {
      ...base,
      type: 'purchase.receive',
      payload: {
        receipt: { id: uuid(40), purchaseId: uuid(41) },
        items: [
          {
            id: uuid(42),
            purchaseReceiptId: uuid(40),
            purchaseItemId: uuid(43),
            qtyMilli: 12000,
            unitCost: 1500,
            movementId: uuid(44),
          },
        ],
        supplierLedgerId: uuid(45),
      },
    };
    expect(operationEnvelopeSchema.safeParse(receive).success).toBe(true);

    const setting = {
      ...base,
      type: 'settings.update',
      payload: { scope: 'BRANCH', key: 'sales.cashRoundingUnit', base: 0, value: 100 },
    };
    expect(operationEnvelopeSchema.safeParse(setting).success).toBe(true);
  });

  it('rejects a variant payload that does not have exactly one base unit', () => {
    const base = {
      opId: uuid(50),
      deviceSeq: 6,
      payloadVersion: 1,
      branchId: uuid(2),
      actorMemberId: uuid(3),
      occurredAt: now,
    };
    const variant = {
      id: uuid(60),
      productId: uuid(61),
      name: 'Default',
      baseUnitId: uuid(62),
      isDefault: true,
      isActive: true,
    };
    const unit = {
      id: uuid(63),
      variantId: uuid(60),
      unitId: uuid(62),
      factorMilli: 1000,
      isBase: false,
    };
    const envelope = {
      ...base,
      type: 'variant.create',
      payload: { variant, units: [unit], barcodes: [], prices: [] },
    };
    expect(operationEnvelopeSchema.safeParse(envelope).success).toBe(false);
    const withBase = {
      ...envelope,
      payload: { ...envelope.payload, units: [{ ...unit, isBase: true }] },
    };
    expect(operationEnvelopeSchema.safeParse(withBase).success).toBe(true);
  });
});

describe('settings catalogue', () => {
  it('has a default for every fixed key and validates each default', () => {
    for (const key of FIXED_SETTING_KEYS) {
      expect(parseSettingValue(key, SETTING_DEFAULTS[key])).toEqual(SETTING_DEFAULTS[key]);
    }
  });

  it('recognises dynamic role discount-limit keys', () => {
    const roleId = uuid(80);
    const key = `sales.discountLimit.${roleId}`;
    expect(discountLimitRoleId(key)).toBe(roleId);
    expect(discountLimitRoleId('sales.discountLimit.not-a-uuid')).toBeNull();
    expect(isSettingKey(key)).toBe(true);
    expect(isSettingKey('sales.cashRoundingUnit')).toBe(true);
    expect(isSettingKey('sales.unknown')).toBe(false);
    expect(parseSettingValue(key, 2000)).toBe(2000);
    expect(() => parseSettingValue(key, 10_001)).toThrow();
    expect(() => parseSettingValue('sales.unknown', 1)).toThrow(RangeError);
  });

  it('enforces key value types and bounds', () => {
    expect(() => parseSettingValue('sales.allowNegativeStock', 'yes')).toThrow();
    expect(() => parseSettingValue('sales.cashRoundingUnit', -1)).toThrow();
    expect(() => parseSettingValue('security.autoLockMinutes', 0)).toThrow();
    expect(() => parseSettingValue('security.autoLockMinutes', 61)).toThrow();
    expect(() => parseSettingValue('security.offlineRestrictDays', 6)).toThrow();
    expect(() => parseSettingValue('receipt.language', 'th')).toThrow();
    expect(parseSettingValue('receipt.language', 'en')).toBe('en');
  });

  it('rejects unknown keys, branch-only overrides and invalid base or value in settings.update', () => {
    const payload = { scope: 'ORGANIZATION', key: 'sales.taxEnabled', base: false, value: true };
    expect(settingsUpdatePayloadSchema.safeParse(payload).success).toBe(true);
    expect(settingsUpdatePayloadSchema.safeParse({ ...payload, key: 'sales.nope' }).success).toBe(
      false,
    );
    expect(settingsUpdatePayloadSchema.safeParse({ ...payload, scope: 'BRANCH' }).success).toBe(
      false,
    );
    expect(settingsUpdatePayloadSchema.safeParse({ ...payload, value: 'true' }).success).toBe(
      false,
    );
    expect(settingsUpdatePayloadSchema.safeParse({ ...payload, base: 'false' }).success).toBe(
      false,
    );
    expect(settingsUpdatePayloadSchema.safeParse({ ...payload, base: null }).success).toBe(true);
    expect(
      settingsUpdatePayloadSchema.safeParse({
        scope: 'BRANCH',
        key: 'receipt.language',
        base: null,
        value: 'my',
      }).success,
    ).toBe(true);
  });
});

describe('conflict type codes', () => {
  it('lists all 15 codes from AGENTS.md', () => {
    expect(CONFLICT_TYPES).toHaveLength(15);
    expect(new Set(CONFLICT_TYPES).size).toBe(15);
  });
});
