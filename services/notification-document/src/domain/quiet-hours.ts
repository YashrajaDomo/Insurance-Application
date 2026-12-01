// Quiet hours check: is a UTC time inside the [start, end) window? Windows may wrap past midnight.

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

export function isQuietTime(now: Date, quiet: { start: string; end: string } | null): boolean {
  if (!quiet) return false;
  const start = minutes(quiet.start);
  const end = minutes(quiet.end);
  const t = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (start === end) return false;
  if (start < end) return t >= start && t < end;
  return t >= start || t < end; // e.g. 22:00-06:00
}
