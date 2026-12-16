import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const ENCRYPTED_PREFIX = 'enc:v1:';
const IV_LENGTH = 12;

function isWeakEncryptionKey(keyBuf: Buffer): boolean {
  // Reject all-zero or single-byte repeated keys (e.g. 0x00 * 32, 0xff * 32)
  if (keyBuf.every((byte) => byte === keyBuf[0])) {
    return true;
  }
  // Reject low-entropy repeated patterns (fewer than 8 distinct byte values across 32 bytes)
  if (new Set(keyBuf).size < 8) {
    return true;
  }
  return false;
}

/**
 * Parse SMTP_ENCRYPTION_KEY as a 32-byte key.
 * Accepts either 64 hex characters or 32-byte base64 string.
 * Rejects all-zero, repeated-byte, or low-entropy placeholder keys.
 */
function getEncryptionKey(): Buffer {
  const raw = process.env.SMTP_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error('SMTP_ENCRYPTION_KEY environment variable is required');
  }

  let keyBuf: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    keyBuf = Buffer.from(raw, 'hex');
  } else {
    const base64Buf = Buffer.from(raw, 'base64');
    if (base64Buf.length === 32) {
      keyBuf = base64Buf;
    }
  }

  if (!keyBuf) {
    throw new Error(
      'SMTP_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex characters or base64'
    );
  }

  if (isWeakEncryptionKey(keyBuf)) {
    throw new Error(
      'SMTP_ENCRYPTION_KEY is insecure (all-zero or low-entropy repeated bytes). Generate a random 32-byte key via `openssl rand -hex 32`.'
    );
  }

  return keyBuf;
}

/**
 * Validate SMTP_ENCRYPTION_KEY configuration (used at startup in production).
 */
export function validateSmtpEncryptionKey(): void {
  getEncryptionKey();
}

/**
 * Check whether a stored credential is already encrypted with the current format.
 */
export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

/**
 * Encrypt a plaintext SMTP credential using AES-256-GCM.
 * Format: enc:v1:<iv_b64>:<tag_b64>:<ciphertext_b64>
 */
export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt a stored SMTP credential.
 * Backward compatibility: if the stored value does not carry the `enc:v1:` prefix,
 * it is treated as a legacy plaintext credential and returned as-is so existing
 * SMTP accounts continue working without data loss until re-saved or migrated.
 */
export function decryptSecret(stored: string): string {
  if (!isEncryptedSecret(stored)) {
    return stored;
  }

  const parts = stored.slice(ENCRYPTED_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted SMTP credential format');
  }

  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
