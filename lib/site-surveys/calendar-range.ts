import { addDays, weekday } from "./time";
import type { SurveyStatus } from "./types";

// Which LA dates each survey calendar view covers. Shared by the calendar
// (client) and the Site Surveys page (server, which loads the first view
// up front), so both always ask for exactly the same range.

export type View = "day" | "week" | "month" | "list";
export type Filter = "all" | "unlinked" | "review";

// The list view shows every survey from today through this many days out.
export const LIST_DAYS = 180;

export function weekStart(date: string): string {
  return addDays(date, -weekday(date));
}

export function monthGridStart(date: string): string {
  return weekStart(`${date.slice(0, 7)}-01`);
}

export function rangeFor(view: View, anchor: string, today: string, status: SurveyStatus | null): { from: string; to: string } {
  // A status filter in List view also looks back (e.g. recent Completed).
  if (view === "list") return { from: status ? addDays(today, -LIST_DAYS) : today, to: addDays(today, LIST_DAYS) };
  if (view === "day") return { from: anchor, to: addDays(anchor, 1) };
  if (view === "week") {
    const s = weekStart(anchor);
    return { from: s, to: addDays(s, 7) };
  }
  const s = monthGridStart(anchor);
  return { from: s, to: addDays(s, 42) };
}

// Identifies one loaded range (view, date, filter, status).
export function rangeKey(view: View, anchor: string, filter: Filter, status: SurveyStatus | null): string {
  return `${view}|${anchor}|${filter}|${status}`;
}
