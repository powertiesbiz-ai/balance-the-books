/**
 * dates.ts — local calendar-date helpers. Puzzles and streaks are keyed
 * to the player's LOCAL calendar date (the LinkedIn-games convention):
 * a new puzzle at local midnight, a streak day is a local day.
 */

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

const WEEKDAYS = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "YYYY-MM-DD" for a Date, in local time. */
export function dateKeyOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Today's local date key. */
export function todayKey(now = new Date()): string {
  return dateKeyOf(now);
}

/** Epoch ms of local midnight at the start of the given date key's day. */
export function startOfDayMs(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** Day of week for a date key: 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Add n days to a date key (pure calendar math, timezone-safe). */
export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** "Nov 28" — the short form used in the share line. */
export function shortDate(key: string): string {
  const [, m, d] = key.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

/** "Friday, November 28, 2026" — the long form shown in the header. */
export function longDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${WEEKDAYS[dayOfWeek(key)]}, ${MONTHS_LONG[m - 1]} ${d}, ${y}`;
}
