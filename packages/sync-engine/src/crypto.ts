/**
 * WebCrypto helpers for device identity, canonical JSON hashing, and
 * passphrase-encrypted offline backups (API_SPECIFICATION.md §9.2,
 * OFFLINE_ARCHITECTURE.md §7, SECURITY.md §5).
 */
import type {
  BackupFileHeader,
  BackupPayload,
  DevicePublicKeyJwk,
  EncryptedBackupFile,
} from './types.js';

export const DEFAULT_BACKUP_PBKDF2_ITERATIONS = 600_000;
export const MIN_BACKUP_PASSPHRASE_LENGTH = 10;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function subtle(): SubtleCrypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto SubtleCrypto is not available in this environment');
  }
  return globalThis.crypto.subtle;
}

/** Encodes bytes to standard base64 without blowing the call stack on large payloads. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(base64url: string): Uint8Array {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToBytes(padded + '='.repeat(padLen));
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Generates an ECDSA P-256 device key pair. The private key is non-extractable
 * so scripts cannot read raw private key material out of IndexedDB.
 */
export async function generateDeviceKeyPair(): Promise<{
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicKeyJwk: DevicePublicKeyJwk;
}> {
  const pair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  const exported = await subtle().exportKey('jwk', pair.publicKey);
  if (
    exported.kty !== 'EC' ||
    exported.crv !== 'P-256' ||
    typeof exported.x !== 'string' ||
    typeof exported.y !== 'string'
  ) {
    throw new Error('Failed to export P-256 public JWK');
  }
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicKeyJwk: {
      kty: 'EC',
      crv: 'P-256',
      x: exported.x,
      y: exported.y,
    },
  };
}

/**
 * Signs a UTF-8 message with the device's P-256 private key and returns
 * base64url-encoded raw `r‖s` (64 bytes, WebCrypto IEEE P1363 format),
 * matching `apps/api/src/auth/device-crypto.ts`.
 */
export async function signDeviceMessage(privateKey: CryptoKey, message: string): Promise<string> {
  const signature = await subtle().sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    privateKey,
    textEncoder.encode(message),
  );
  return bytesToBase64Url(new Uint8Array(signature));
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

/**
 * Deterministic canonical JSON stringify with lexicographically sorted keys.
 * Matches `apps/api/src/common/crypto.ts` byte-for-byte.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await subtle().digest('SHA-256', textEncoder.encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? textEncoder.encode(value) : value;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle().digest('SHA-256', copy);
  return bytesToHex(new Uint8Array(digest));
}

// ---------------------------------------------------------------------------
// Passphrase-encrypted offline backups (PBKDF2-SHA-256 + AES-256-GCM)
// ---------------------------------------------------------------------------

export interface EncryptBackupOptions {
  readonly organizationId: string;
  readonly deviceId: string;
  readonly deviceCode: string;
  readonly exportedAt?: string;
  /** PBKDF2 iteration count. Defaults to 600,000 (SECURITY.md §5). */
  readonly iterations?: number;
}

async function deriveBackupAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage,
): Promise<CryptoKey> {
  const keyMaterial = await subtle().importKey(
    'raw',
    textEncoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const saltCopy = new Uint8Array(salt.byteLength);
  saltCopy.set(salt);
  return subtle().deriveKey(
    {
      name: 'PBKDF2',
      salt: saltCopy,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

export async function encryptBackup(
  payload: BackupPayload,
  passphrase: string,
  options: EncryptBackupOptions,
): Promise<EncryptedBackupFile> {
  if (passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new RangeError(
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`,
    );
  }
  const iterations = options.iterations ?? DEFAULT_BACKUP_PBKDF2_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError('PBKDF2 iterations must be a positive integer');
  }

  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const header: BackupFileHeader = {
    formatVersion: 1,
    organizationId: options.organizationId,
    deviceId: options.deviceId,
    deviceCode: options.deviceCode,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    kdf: 'PBKDF2-SHA-256',
    iterations,
    saltBase64: bytesToBase64(salt),
    ivBase64: bytesToBase64(iv),
    cipher: 'AES-256-GCM',
  };

  const aesKey = await deriveBackupAesKey(passphrase, salt, iterations, 'encrypt');
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const aad = textEncoder.encode(canonicalJson(header));
  const ciphertext = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    aesKey,
    plaintext,
  );

  return {
    header,
    ciphertextBase64: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export class BackupDecryptError extends Error {
  readonly code: 'INVALID_BACKUP_FORMAT' | 'BACKUP_DECRYPT_FAILED';

  constructor(code: 'INVALID_BACKUP_FORMAT' | 'BACKUP_DECRYPT_FAILED', message: string) {
    super(message);
    this.name = 'BackupDecryptError';
    this.code = code;
  }
}

export async function decryptBackup(
  encrypted: EncryptedBackupFile,
  passphrase: string,
): Promise<BackupPayload> {
  if (
    !encrypted ||
    typeof encrypted !== 'object' ||
    !encrypted.header ||
    encrypted.header.formatVersion !== 1 ||
    encrypted.header.kdf !== 'PBKDF2-SHA-256' ||
    encrypted.header.cipher !== 'AES-256-GCM' ||
    !Number.isInteger(encrypted.header.iterations) ||
    encrypted.header.iterations < 1 ||
    typeof encrypted.ciphertextBase64 !== 'string'
  ) {
    throw new BackupDecryptError('INVALID_BACKUP_FORMAT', 'Unsupported or malformed backup file');
  }

  let salt: Uint8Array;
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = base64ToBytes(encrypted.header.saltBase64);
    iv = base64ToBytes(encrypted.header.ivBase64);
    ciphertext = base64ToBytes(encrypted.ciphertextBase64);
  } catch {
    throw new BackupDecryptError('INVALID_BACKUP_FORMAT', 'Corrupted base64 data in backup file');
  }

  const aesKey = await deriveBackupAesKey(passphrase, salt, encrypted.header.iterations, 'decrypt');
  const aad = textEncoder.encode(canonicalJson(encrypted.header));
  const ivCopy = new Uint8Array(iv.byteLength);
  ivCopy.set(iv);
  const ctCopy = new Uint8Array(ciphertext.byteLength);
  ctCopy.set(ciphertext);

  let plaintextBuf: ArrayBuffer;
  try {
    plaintextBuf = await subtle().decrypt(
      { name: 'AES-GCM', iv: ivCopy, additionalData: aad },
      aesKey,
      ctCopy,
    );
  } catch {
    throw new BackupDecryptError(
      'BACKUP_DECRYPT_FAILED',
      'Could not decrypt backup (wrong passphrase or corrupted file)',
    );
  }

  try {
    return JSON.parse(textDecoder.decode(plaintextBuf)) as BackupPayload;
  } catch {
    throw new BackupDecryptError(
      'INVALID_BACKUP_FORMAT',
      'Decrypted backup payload is not valid JSON',
    );
  }
}
