import { describe, expect, it } from "vitest";
import { computeOpenSlots, fitsAvailability, type AvailabilityData } from "./availability";
import { formatRange, laDate, laTime, laToUtc } from "./time";

const empty: AvailabilityData = { rules: [], blocks: [], openSlots: [], templates: [], overrides: [] };
// Mon Dec 21 2026 – Sun Dec 27 2026 (PST, UTC-8).
const MON = "2026-12-21";
const TUE = "2026-12-22";

const times = (slots: { start: string }[]) => slots.map((s) => `${laDate(new Date(s.start))} ${laTime(new Date(s.start))}`);

describe("LA time helpers", () => {
  it("converts LA wall time to UTC across DST", () => {
    expect(laToUtc("2026-12-21", "09:00").toISOString()).toBe("2026-12-21T17:00:00.000Z");
    expect(laToUtc("2026-07-01", "09:00").toISOString()).toBe("2026-07-01T16:00:00.000Z");
  });
  it("formats an arrival window", () => {
    expect(formatRange(laToUtc(MON, "09:00").toISOString(), laToUtc(MON, "11:00").toISOString())).toBe("9:00–11:00 AM");
    expect(formatRange(laToUtc(MON, "11:00").toISOString(), laToUtc(MON, "13:00").toISOString())).toBe("11:00 AM–1:00 PM");
  });
});

describe("mode 1: weekly hours + blocked time", () => {
  const data: AvailabilityData = {
    ...empty,
    rules: [
      { weekday: 1, start_time: "08:00", end_time: "12:00" },
      { weekday: 1, start_time: "13:00", end_time: "16:00" },
      { weekday: 2, start_time: "08:00", end_time: "11:00" },
    ],
  };

  it("makes 1-hour slots inside each range of hours", () => {
    const slots = computeOpenSlots({ mode: "weekly", slotMinutes: 60, data, busy: [], fromDate: MON, toDate: MON });
    expect(times(slots)).toEqual([
      `${MON} 08:00`, `${MON} 09:00`, `${MON} 10:00`, `${MON} 11:00`,
      `${MON} 13:00`, `${MON} 14:00`, `${MON} 15:00`,
    ]);
  });

  it("removes blocked time, all-day blocks, weekly repeats and booked surveys", () => {
    const slots = computeOpenSlots({
      mode: "weekly",
      slotMinutes: 60,
      data: {
        ...data,
        blocks: [
          { start_date: MON, end_date: MON, start_time: "09:30", end_time: "10:30", repeat_weekly: false },
          { start_date: "2026-12-14", end_date: null, start_time: "13:00", end_time: "14:00", repeat_weekly: true },
          { start_date: TUE, end_date: TUE, start_time: null, end_time: null, repeat_weekly: false },
        ],
      },
      busy: [{ start: laToUtc(MON, "11:00").toISOString(), end: laToUtc(MON, "12:00").toISOString() }],
      fromDate: MON,
      toDate: TUE,
    });
    expect(times(slots)).toEqual([`${MON} 08:00`, `${MON} 14:00`, `${MON} 15:00`]);
  });

  it("never offers same-day slots when the earliest is tomorrow", () => {
    const slots = computeOpenSlots({
      mode: "weekly",
      slotMinutes: 60,
      data,
      busy: [],
      fromDate: MON,
      toDate: TUE,
      earliest: laToUtc(TUE, "00:00"),
    });
    expect(slots.every((s) => laDate(new Date(s.start)) === TUE)).toBe(true);
    expect(times(slots)[0]).toBe(`${TUE} 08:00`);
  });

  it("flags a booking that no longer fits after time is blocked", () => {
    const start = laToUtc(MON, "09:00").toISOString();
    const end = laToUtc(MON, "10:00").toISOString();
    expect(fitsAvailability("weekly", 60, data, start, end)).toBe(true);
    const blocked = { ...data, blocks: [{ start_date: MON, end_date: MON, start_time: null, end_time: null, repeat_weekly: false }] };
    expect(fitsAvailability("weekly", 60, blocked, start, end)).toBe(false);
  });
});

describe("mode 2: open slots only", () => {
  it("offers only the opened slots, minus bookings", () => {
    const data: AvailabilityData = {
      ...empty,
      openSlots: [
        { starts_at: laToUtc(MON, "10:00").toISOString() },
        { starts_at: laToUtc(MON, "14:00").toISOString() },
        { starts_at: laToUtc(TUE, "09:00").toISOString() },
      ],
    };
    const slots = computeOpenSlots({
      mode: "open_slots",
      slotMinutes: 60,
      data,
      busy: [{ start: laToUtc(MON, "14:00").toISOString(), end: laToUtc(MON, "15:00").toISOString() }],
      fromDate: MON,
      toDate: TUE,
    });
    expect(times(slots)).toEqual([`${MON} 10:00`, `${TUE} 09:00`]);
  });
});

describe("mode 3: fixed daily slot template", () => {
  const data: AvailabilityData = {
    ...empty,
    templates: [
      { weekday: 1, start_time: "08:00" },
      { weekday: 1, start_time: "10:00" },
      { weekday: 1, start_time: "13:00" },
      { weekday: 2, start_time: "08:00" },
    ],
  };

  it("offers the weekday's template times", () => {
    const slots = computeOpenSlots({ mode: "template", slotMinutes: 60, data, busy: [], fromDate: MON, toDate: MON });
    expect(times(slots)).toEqual([`${MON} 08:00`, `${MON} 10:00`, `${MON} 13:00`]);
  });

  it("applies per-date on/off and whole-day off", () => {
    const slots = computeOpenSlots({
      mode: "template",
      slotMinutes: 60,
      data: {
        ...data,
        overrides: [
          { date: MON, start_time: "10:00", is_open: false },
          { date: MON, start_time: "15:00", is_open: true },
          { date: TUE, start_time: null, is_open: false },
        ],
      },
      busy: [],
      fromDate: MON,
      toDate: TUE,
    });
    expect(times(slots)).toEqual([`${MON} 08:00`, `${MON} 13:00`, `${MON} 15:00`]);
  });
});
