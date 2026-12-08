import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Field-level encryption for sensitive data at rest (AES-256-GCM, versioned keys).
 * Ciphertext format: `enc:<keyId>:<iv b64>:<tag b64>:<data b64>`.
 * Rotation: add a new key, switch DATA_ENCRYPTION_ACTIVE_KEY, re-encrypt in the
 * background; old keys stay in the ring until no ciphertext references them.
 */
export class FieldCipher {
  private readonly keys = new Map<string, Buffer>();
  constructor(
    spec: string,
    private readonly activeKeyId: string,
  ) {
    for (const part of spec
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      const idx = part.indexOf(':');
      const id = part.slice(0, idx);
      const key = Buffer.from(part.slice(idx + 1), 'base64');
      if (!id || key.length !== 32)
        throw new Error('DATA_ENCRYPTION_KEYS entries must be keyId:base64(32 bytes)');
      this.keys.set(id, key);
    }
    if (!this.keys.has(activeKeyId)) throw new Error('DATA_ENCRYPTION_ACTIVE_KEY not present in key ring');
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keys.get(this.activeKeyId)!, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [
      'enc',
      this.activeKeyId,
      iv.toString('base64'),
      cipher.getAuthTag().toString('base64'),
      data.toString('base64'),
    ].join(':');
  }

  decrypt(value: string): string {
    const [prefix, keyId, iv, tag, data] = value.split(':');
    if (prefix !== 'enc' || !keyId || !iv || !tag || data === undefined)
      throw new Error('Not an encrypted value');
    const key = this.keys.get(keyId);
    if (!key) throw new Error(`Unknown encryption key ${keyId}`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }

  /**
   * Keyed, one-way fingerprint of a value: `fp:<keyId>:<hmac b64url>`. Lets another service holding the same key
   * ring check whether a value matches (e.g. a date of birth for KYC) without the value itself being sent or stored.
   */
  fingerprint(plain: string): string {
    return `fp:${this.activeKeyId}:${this.mac(this.activeKeyId, plain)}`;
  }

  /** true/false when the fingerprint's key is in the ring; null when it cannot be checked. */
  fingerprintMatches(fingerprint: string, plain: string): boolean | null {
    const [prefix, keyId, mac] = fingerprint.split(':');
    if (prefix !== 'fp' || !keyId || !mac || !this.keys.has(keyId)) return null;
    const a = Buffer.from(mac);
    const b = Buffer.from(this.mac(keyId, plain));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private mac(keyId: string, plain: string): string {
    // A separate key derived for fingerprints, so the encryption key itself is never used as an HMAC key.
    const key = createHmac('sha256', this.keys.get(keyId)!).update('field-fingerprint-v1').digest();
    return createHmac('sha256', key).update(plain.trim()).digest('base64url');
  }

  encryptNullable(v: string | null | undefined): string | null {
    return v == null ? null : this.encrypt(v);
  }
  decryptNullable(v: string | null | undefined): string | null {
    return v == null ? null : this.decrypt(v);
  }
}

/** Dev/test-only deterministic key ring. Refused in production by loadConfig callers. */
export const DEV_ENCRYPTION_KEYS = `dev1:${Buffer.alloc(32, 7).toString('base64')}`;

export function cipherFromConfig(cfg: {
  NODE_ENV: string;
  DATA_ENCRYPTION_KEYS?: string | undefined;
  DATA_ENCRYPTION_ACTIVE_KEY?: string | undefined;
}): FieldCipher {
  if (cfg.DATA_ENCRYPTION_KEYS && cfg.DATA_ENCRYPTION_ACTIVE_KEY) {
    return new FieldCipher(cfg.DATA_ENCRYPTION_KEYS, cfg.DATA_ENCRYPTION_ACTIVE_KEY);
  }
  if (cfg.NODE_ENV === 'production') throw new Error('DATA_ENCRYPTION_KEYS is required in production');
  return new FieldCipher(DEV_ENCRYPTION_KEYS, 'dev1');
}
