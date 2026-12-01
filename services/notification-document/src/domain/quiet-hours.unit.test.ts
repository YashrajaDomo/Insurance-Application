// Unit tests for the quiet-hours window.
import { describe, expect, it } from 'vitest';
import { isQuietTime } from './quiet-hours.js';

const at = (hhmm: string) => new Date(`2026-06-01T${hhmm}:00Z`);

describe('quiet hours', () => {
  it('[AC-NTF-07] no window means never quiet', () => {
    expect(isQuietTime(at('03:00'), null)).toBe(false);
  });

  it('[AC-NTF-07] same-day window is [start, end)', () => {
    const q = { start: '09:00', end: '17:00' };
    expect(isQuietTime(at('08:59'), q)).toBe(false);
    expect(isQuietTime(at('09:00'), q)).toBe(true);
    expect(isQuietTime(at('16:59'), q)).toBe(true);
    expect(isQuietTime(at('17:00'), q)).toBe(false);
  });

  it('[AC-NTF-07] window can wrap past midnight', () => {
    const q = { start: '22:00', end: '06:00' };
    expect(isQuietTime(at('23:30'), q)).toBe(true);
    expect(isQuietTime(at('05:59'), q)).toBe(true);
    expect(isQuietTime(at('06:00'), q)).toBe(false);
    expect(isQuietTime(at('12:00'), q)).toBe(false);
  });
});
