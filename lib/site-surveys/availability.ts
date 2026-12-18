// Open slots for a technician, for any of the three availability modes.
// Pure (no database), so every booking screen and the tests share it.
import type { AvailabilityMode, Slot } from "./types";
import { addDays, laDate, laTime, laToUtc, minutesToTime, timeToMinutes, weekday } from "./time";

export type AvailabilityRule = { weekday: number; start_time: string; end_time: string };
export type AvailabilityBlock = {
  id?: string;
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  repeat_weekly: boolean;
  reason?: string | null;
};
export type OpenSlotRow = { starts_at: string };
export type TemplateSlot = { weekday: number; start_time: string };
export type SlotOverride = { date: string; start_time: string | null; is_open: boolean };
export type BusyRange = { id?: string; start: string; end: string };

export type AvailabilityData = {
  rules: AvailabilityRule[];
  blocks: AvailabilityBlock[];
  openSlots: OpenSlotRow[];
  templates: TemplateSlot[];
  overrides: SlotOverride[];
};

export type SlotQuery = {
  mode: AvailabilityMode;
  slotMinutes: number;
  data: AvailabilityData;
  busy: BusyRange[];
  fromDate: string; // inclusive, LA
  toDate: string; // inclusive, LA
  // Nothing starting before this instant (e.g. start of tomorrow for reps).
  earliest?: Date;
};

const hhmm = (t: string) => t.slice(0, 5);

export function blockAppliesOn(block: AvailabilityBlock, date: string): boolean {
  if (date < block.start_date) return false;
  if (block.end_date && date > block.end_date) return false;
  if (block.repeat_weekly) return weekday(date) === weekday(block.start_date);
  return true;
}

// Blocked minute ranges on a date ([0, 1440) for all-day blocks).
function blockedRanges(blocks: AvailabilityBlock[], date: string): [number, number][] {
  return blocks
    .filter((b) => blockAppliesOn(b, date))
    .map((b) => (b.start_time && b.end_time ? [timeToMinutes(b.start_time), timeToMinutes(b.end_time)] : [0, 1440]));
}

// Slot start times ("HH:MM") a date offers before bookings are removed.
export function candidateStarts(mode: AvailabilityMode, slotMinutes: number, data: AvailabilityData, date: string): string[] {
  const dow = weekday(date);
  if (mode === "weekly") {
    const blocked = blockedRanges(data.blocks, date);
    const starts: string[] = [];
    for (const rule of data.rules.filter((r) => r.weekday === dow)) {
      const end = timeToMinutes(rule.end_time);
      for (let s = timeToMinutes(rule.start_time); s + slotMinutes <= end; s += slotMinutes) {
        const e = s + slotMinutes;
        if (!blocked.some(([bs, be]) => s < be && e > bs)) starts.push(minutesToTime(s));
      }
    }
    return [...new Set(starts)].sort();
  }
  if (mode === "open_slots") {
    return data.openSlots
      .map((o) => new Date(o.starts_at))
      .filter((d) => laDate(d) === date)
      .map((d) => laTime(d))
      .sort();
  }
  // template
  const dayOverrides = data.overrides.filter((o) => o.date === date);
  if (dayOverrides.some((o) => o.start_time === null && !o.is_open)) return [];
  const starts = new Set(data.templates.filter((t) => t.weekday === dow).map((t) => hhmm(t.start_time)));
  for (const o of dayOverrides) {
    if (o.start_time === null) continue;
    if (o.is_open) starts.add(hhmm(o.start_time));
    else starts.delete(hhmm(o.start_time));
  }
  return [...starts].sort();
}

export function computeOpenSlots(q: SlotQuery): Slot[] {
  const slots: Slot[] = [];
  const busy = q.busy.map((b) => [new Date(b.start).getTime(), new Date(b.end).getTime()] as const);
  for (let date = q.fromDate; date <= q.toDate; date = addDays(date, 1)) {
    for (const start of candidateStarts(q.mode, q.slotMinutes, q.data, date)) {
      const s = laToUtc(date, start).getTime();
      const e = s + q.slotMinutes * 60000;
      if (q.earliest && s < q.earliest.getTime()) continue;
      if (busy.some(([bs, be]) => s < be && e > bs)) continue;
      slots.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });
    }
  }
  return slots;
}

// Whether a booked time still fits the tech's availability (used to flag
// conflicts after hours change or time gets blocked).
export function fitsAvailability(
  mode: AvailabilityMode,
  slotMinutes: number,
  data: AvailabilityData,
  startIso: string,
  endIso: string
): boolean {
  const start = new Date(startIso);
  const date = laDate(start);
  const startMin = (start.getTime() - laToUtc(date, "00:00").getTime()) / 60000;
  const endMin = startMin + (new Date(endIso).getTime() - start.getTime()) / 60000;
  if (mode === "weekly") {
    const dow = weekday(date);
    const inHours = data.rules.some(
      (r) => r.weekday === dow && startMin >= timeToMinutes(r.start_time) && endMin <= timeToMinutes(r.end_time)
    );
    if (!inHours) return false;
    return !blockedRanges(data.blocks, date).some(([bs, be]) => startMin < be && endMin > bs);
  }
  return candidateStarts(mode, slotMinutes, data, date).includes(minutesToTime(Math.round(startMin)));
}
