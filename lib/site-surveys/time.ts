// Site survey times are shown and reasoned about in Los Angeles time and
// stored in UTC. Dates are "YYYY-MM-DD" strings, times "HH:MM".

export const SURVEY_TZ = "America/Los_Angeles";

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: SURVEY_TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function laParts(d: Date) {
  const p: Record<string, number> = {};
  for (const part of partsFormatter.formatToParts(d)) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

// LA's offset from UTC at an instant, in minutes (-480 or -420).
function offsetMinutes(d: Date): number {
  const p = laParts(d);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
}

// The UTC instant of a wall-clock time in LA.
export function laToUtc(date: string, time: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = offsetMinutes(new Date(guess));
  let t = guess - first * 60000;
  const second = offsetMinutes(new Date(t));
  if (second !== first) t = guess - second * 60000;
  return new Date(t);
}

export function laDate(d: Date): string {
  const p = laParts(d);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function laTime(d: Date): string {
  const p = laParts(d);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

// 0 = Sunday.
export function weekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function minutesToTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// ── display ──
const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: SURVEY_TZ, hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: SURVEY_TZ, weekday: "short", month: "short", day: "numeric" });
const longDayFmt = new Intl.DateTimeFormat("en-US", { timeZone: SURVEY_TZ, weekday: "long", month: "long", day: "numeric" });

export function formatTime(iso: string | Date): string {
  return timeFmt.format(new Date(iso));
}

export function formatDay(iso: string | Date): string {
  return dayFmt.format(new Date(iso));
}

export function formatLongDay(iso: string | Date): string {
  return longDayFmt.format(new Date(iso));
}

// "9:00–11:00 AM" (one AM/PM when both match).
export function formatRange(startIso: string, endIso: string): string {
  const a = formatTime(startIso);
  const b = formatTime(endIso);
  const [aTime, aPeriod] = a.split(" ");
  const [, bPeriod] = b.split(" ");
  return aPeriod === bPeriod ? `${aTime}–${b}` : `${a}–${b}`;
}

// A date string ("YYYY-MM-DD") shown as "Mon, Dec 22" without timezone drift.
export function formatDateOnly(date: string): string {
  return formatDay(laToUtc(date, "12:00"));
}

export function formatTimeOnly(time: string): string {
  return formatTime(laToUtc("2026-01-05", time));
}
