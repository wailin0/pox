/**
 * Money helpers. Amounts are integer minor units (MMK: 1 kyat, exponent 0).
 * All intermediate arithmetic is BigInt; results must fit a JavaScript safe integer.
 *
 * Rounding convention (ADR-52): "half up" means ties round away from zero
 * (2.5 → 3, −2.5 → −3), so positive and negative amounts round symmetrically.
 */

export type MinorUnits = number;

export function assertSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer, received ${String(value)}`);
  }
  return value;
}

export function assertNonNegativeInteger(value: number, label: string): number {
  assertSafeInteger(value, label);
  if (value < 0) {
    throw new RangeError(`${label} must be >= 0, received ${String(value)}`);
  }
  return value;
}

export function assertPositiveInteger(value: number, label: string): number {
  assertSafeInteger(value, label);
  if (value <= 0) {
    throw new RangeError(`${label} must be > 0, received ${String(value)}`);
  }
  return value;
}

/** Converts a BigInt to a safe number or throws. */
export function toSafeInteger(value: bigint, label: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`${label} is outside the safe integer range`);
  }
  return Number(value);
}

/**
 * Rounds numerator / denominator to the nearest integer, ties away from zero.
 * denominator must be > 0.
 */
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError('denominator must be > 0');
  }
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  let quotient = absolute / denominator;
  const remainder = absolute % denominator;
  if (remainder * 2n >= denominator) {
    quotient += 1n;
  }
  return negative ? -quotient : quotient;
}

/** Computes roundHalfUp(value × multiplier / divisor) with a BigInt intermediate. */
export function mulDivHalfUp(
  value: number,
  multiplier: number,
  divisor: number,
  label: string,
): number {
  assertSafeInteger(value, label);
  assertSafeInteger(multiplier, `${label} multiplier`);
  assertSafeInteger(divisor, `${label} divisor`);
  if (divisor <= 0) {
    throw new RangeError(`${label} divisor must be > 0`);
  }
  return toSafeInteger(roundHalfUpDiv(BigInt(value) * BigInt(multiplier), BigInt(divisor)), label);
}

/** Sums safe integers, rejecting overflow. */
export function sumSafe(values: readonly number[], label = 'sum'): number {
  let total = 0n;
  for (const [index, value] of values.entries()) {
    assertSafeInteger(value, `${label}[${index}]`);
    total += BigInt(value);
  }
  return toSafeInteger(total, label);
}

/**
 * Splits an integer amount across weights in proportion to each weight, using the
 * largest remainder method. Shares are integers and always sum exactly to `total`.
 * Ties in fractional remainder go to the lower index (line order), so the result is
 * deterministic on every device (ADR-52).
 *
 * Weights must be non-negative and sum to more than zero unless the total is zero.
 */
export function allocateLargestRemainder(total: number, weights: readonly number[]): number[] {
  assertSafeInteger(total, 'total');

  const bigWeights = weights.map((weight, index) => {
    assertNonNegativeInteger(weight, `weights[${index}]`);
    return BigInt(weight);
  });

  if (bigWeights.length === 0) {
    if (total !== 0) {
      throw new RangeError('Cannot allocate a non-zero amount without weights');
    }
    return [];
  }

  const totalWeight = bigWeights.reduce((sum, weight) => sum + weight, 0n);
  if (totalWeight === 0n) {
    if (total !== 0) {
      throw new RangeError('Cannot allocate a non-zero amount across zero weights');
    }
    return weights.map(() => 0);
  }

  const negative = total < 0;
  const absoluteTotal = BigInt(negative ? -total : total);

  const shares: bigint[] = [];
  const remainders: bigint[] = [];
  let distributed = 0n;

  for (const weight of bigWeights) {
    const product = absoluteTotal * weight;
    const share = product / totalWeight;
    shares.push(share);
    remainders.push(product % totalWeight);
    distributed += share;
  }

  // The number of units left is always smaller than the number of weights.
  let left = Number(absoluteTotal - distributed);
  const order = weights
    .map((_, index) => index)
    .sort((a, b) => {
      const remainderA = remainders[a] ?? 0n;
      const remainderB = remainders[b] ?? 0n;
      if (remainderA === remainderB) {
        return a - b;
      }
      return remainderA > remainderB ? -1 : 1;
    });

  for (const index of order) {
    if (left === 0) {
      break;
    }
    shares[index] = (shares[index] ?? 0n) + 1n;
    left -= 1;
  }

  return shares.map((share) => {
    const signed = negative ? -share : share;
    return toSafeInteger(signed, 'allocation share');
  });
}

/**
 * Rounds a non-negative cash amount to the nearest multiple of `unit`, ties away
 * from zero. A unit of 0 means no rounding.
 */
export function roundCashAmount(amount: number, unit: number): number {
  assertNonNegativeInteger(amount, 'amount');
  assertNonNegativeInteger(unit, 'unit');
  if (unit === 0 || unit === 1) {
    return amount;
  }
  const roundedUnits = roundHalfUpDiv(BigInt(amount), BigInt(unit));
  return toSafeInteger(roundedUnits * BigInt(unit), 'rounded cash amount');
}

/**
 * Difference between the rounded cash amount and the exact cash due.
 * Positive when the customer pays more because of rounding, negative when less.
 */
export function cashRoundingAmount(cashDue: number, unit: number): number {
  assertNonNegativeInteger(cashDue, 'cashDue');
  return roundCashAmount(cashDue, unit) - cashDue;
}
