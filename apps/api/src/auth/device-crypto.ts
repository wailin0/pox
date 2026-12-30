import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

export interface DevicePublicKeyJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

const BASE64URL_32 = /^[A-Za-z0-9_-]{43}$/;

/** Checks the JWK is a P-256 public key without private material. */
export function isValidP256PublicJwk(value: unknown): value is DevicePublicKeyJwk {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.kty !== 'EC' || record.crv !== 'P-256') return false;
  if (typeof record.x !== 'string' || typeof record.y !== 'string') return false;
  if (!BASE64URL_32.test(record.x) || !BASE64URL_32.test(record.y)) return false;
  if ('d' in record) return false;
  try {
    createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: record.x, y: record.y }, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Verifies an ECDSA P-256 SHA-256 signature encoded as base64url raw r‖s
 * (WebCrypto format; API_SPECIFICATION §9.2).
 */
export function verifyDeviceSignature(
  publicKey: DevicePublicKeyJwk,
  message: string,
  signatureBase64Url: string,
): boolean {
  try {
    const keyObject = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: publicKey.x, y: publicKey.y },
      format: 'jwk',
    });
    const signature = Buffer.from(signatureBase64Url, 'base64url');
    if (signature.length !== 64) return false;
    return cryptoVerify(
      'sha256',
      Buffer.from(message, 'utf8'),
      {
        key: keyObject,
        dsaEncoding: 'ieee-p1363',
      },
      signature,
    );
  } catch {
    return false;
  }
}

export function deviceTokenSigningMessage(deviceId: string, nonce: string): string {
  return `pos-token-v1\n${deviceId}\n${nonce}`;
}

export function deviceQuarantineSigningMessage(
  deviceId: string,
  nonce: string,
  operationsDigestBase64Url: string,
): string {
  return `pos-quarantine-v1\n${deviceId}\n${nonce}\n${operationsDigestBase64Url}`;
}
