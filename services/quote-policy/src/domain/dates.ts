/** Pure calendar helpers on `YYYY-MM-DD` strings (UTC, no time-of-day). */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(date: string): [number, number, number] {
  const m = DATE_RE.exec(date);
  if (!m) throw new RangeError(`invalid date ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function todayUtc(now: Date = new Date()): string {
  return fmt(now);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = parts(date);
  return fmt(new Date(Date.UTC(y, m - 1, d + days)));
}

/** Calendar month addition, clamping to the last day of the target month (Jan 31 + 1m = Feb 28/29). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = parts(date);
  const targetMonthIndex = m - 1 + months;
  const lastDay = new Date(Date.UTC(y, targetMonthIndex + 1, 0)).getUTCDate();
  return fmt(new Date(Date.UTC(y, targetMonthIndex, Math.min(d, lastDay))));
}

export const QUOTE_VALIDITY_DAYS = 30;
export const RENEWAL_NOTICE_DAYS = 30;

/** Activation dates (domain model §3): expiry = effective + termMonths - 1 day; renewal = expiry - 30 days. */
export function activationDates(activationDate: string, termMonths: number) {
  const effectiveDate = activationDate;
  const expiryDate = addDays(addMonths(effectiveDate, termMonths), -1);
  const renewalDate = addDays(expiryDate, -RENEWAL_NOTICE_DAYS);
  return { effectiveDate, expiryDate, renewalDate };
}

export function quoteValidUntil(createdDate: string): string {
  return addDays(createdDate, QUOTE_VALIDITY_DAYS);
}
