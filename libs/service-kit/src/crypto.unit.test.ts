import { describe, expect, it } from 'vitest';
import { DEV_ENCRYPTION_KEYS, FieldCipher } from './crypto.js';

const other = `k2:${Buffer.alloc(32, 9).toString('base64')}`;

describe('field fingerprints (AC-CUS-03, AC-SAF-05)', () => {
  it('[AC-CUS-03] a fingerprint does not contain the value and is stable for the same key', () => {
    const c = new FieldCipher(DEV_ENCRYPTION_KEYS, 'dev1');
    const fp = c.fingerprint('1990-04-12');
    expect(fp).toMatch(/^fp:dev1:[A-Za-z0-9_-]{43}$/);
    expect(fp).not.toContain('1990');
    expect(c.fingerprint(' 1990-04-12 ')).toBe(fp);
    expect(c.fingerprint('1990-04-13')).not.toBe(fp);
  });

  it('[AC-SAF-05] matches only the same value, and only with a ring that holds the key', () => {
    const producer = new FieldCipher(`${DEV_ENCRYPTION_KEYS},${other}`, 'k2');
    const fp = producer.fingerprint('1990-04-12');
    const consumer = new FieldCipher(`${DEV_ENCRYPTION_KEYS},${other}`, 'dev1'); // rotated: other active key
    expect(consumer.fingerprintMatches(fp, '1990-04-12')).toBe(true);
    expect(consumer.fingerprintMatches(fp, '1991-04-12')).toBe(false);
    expect(new FieldCipher(DEV_ENCRYPTION_KEYS, 'dev1').fingerprintMatches(fp, '1990-04-12')).toBeNull();
    expect(consumer.fingerprintMatches('enc:dev1:x:y:z', '1990-04-12')).toBeNull();
  });
});
