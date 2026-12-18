"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import { useSwipe } from "@/lib/use-swipe";
import type { Appointment, AppointmentAssignment, AppointmentLead, AppointmentStatus } from "./types";

// The Appointments calendar, laid out like the site survey calendar: one
// compact toolbar (date, view, filter, search, +) and a single scrolling
// area. Views: Day (list by default, or an hour timeline), Week, Month,
// and List (the caller's full list, e.g. grouped by status). Shared by the
// admin and rep Appointments pages; each passes its own filtered
// appointments, filter button state, list and "+" action.
type View = "day" | "week" | "month" | "list";

const VIEWS = ["day", "week", "month", "list"] as const;
const PHONE_VIEW_OPTIONS = [
  { value: "day-list", label: "Day · list" },
  { value: "day-timeline", label: "Day · timeline" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "list", label: "All (list)" },
];
const WEEKDAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"];

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function addMonths(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(1);
  x.setMonth(x.getMonth() + n);
  return x;
}
function startOfWeek(d: Date): Date {
  const x = startOfDay(d);
  x.setDate(x.getDate() - x.getDay());
  return x;
}
function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString(undefined, o);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function AppointmentsCalendar({
  appointments,
  statuses,
  leadById,
  assignments = [],
  onSelect,
  listContent,
  filterCount,
  onOpenFilters,
  searchText,
  onSearchChange,
  onAdd,
}: {
  appointments: Appointment[];
  statuses: AppointmentStatus[];
  leadById: Map<string, AppointmentLead>;
  assignments?: AppointmentAssignment[];
  onSelect: (appointmentId: string) => void;
  // Shown in List view, and as search results while searching.
  listContent: React.ReactNode;
  filterCount: number;
  onOpenFilters: () => void;
  searchText: string;
  onSearchChange: (text: string) => void;
  onAdd: () => void;
}) {
  const [view, setView] = useState<View>("day");
  const [dayMode, setDayMode] = useState<"list" | "timeline">("list");
  const [referenceDate, setReferenceDate] = useState(() => new Date());
  const [searchOpen, setSearchOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [today] = useState(() => new Date());
  const isOnToday = isSameDay(referenceDate, today);
  const searching = searchOpen && searchText.trim().length > 0;

  function step(direction: number) {
    if (view === "day") setReferenceDate((d) => addDays(d, direction));
    else if (view === "week") setReferenceDate((d) => addDays(d, direction * 7));
    else setReferenceDate((d) => addMonths(d, direction));
  }
  // Swipe the calendar left/right to go to the next/previous day, week or month.
  const swipe = useSwipe((d) => step(d), view !== "list" && !searchOpen);

  function jumpToDay(day: Date) {
    setReferenceDate(day);
    setView("day");
  }

  const statusById = new Map(statuses.map((s) => [s.id, s]));
  const names = (id: string, role: "opener" | "closer") =>
    assignments
      .filter((x) => x.appointment_id === id && x.role === role)
      .map((x) => x.full_name)
      .join(", ");
  const byDay = new Map<string, Appointment[]>();
  for (const a of [...appointments].sort((x, y) => x.scheduled_at.localeCompare(y.scheduled_at))) {
    const k = dayKey(new Date(a.scheduled_at));
    byDay.set(k, [...(byDay.get(k) ?? []), a]);
  }
  const dayItems = (d: Date) => byDay.get(dayKey(d)) ?? [];
  const card = (a: Appointment, dense = false) => (
    <AppointmentCard
      key={a.id}
      appointment={a}
      lead={leadById.get(a.lead_id)}
      status={statusById.get(a.status_id)}
      opener={names(a.id, "opener")}
      closer={names(a.id, "closer")}
      onSelect={onSelect}
      dense={dense}
    />
  );

  // Back to the top (or, on a phone's week list, the first day with
  // appointments) whenever the day/week/view changes.
  const scrollKey = `${view}|${dayMode}|${dayKey(referenceDate)}`;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || (view === "day" && dayMode === "timeline")) return;
    if (view === "week" && !window.matchMedia("(min-width: 640px)").matches) {
      const first = el.querySelector<HTMLElement>('[data-has-items="true"]');
      el.scrollTop = first ? first.offsetTop - el.offsetTop : 0;
      return;
    }
    el.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the shown range changes
  }, [scrollKey]);

  const weekStart = startOfWeek(referenceDate);
  const weekEnd = addDays(weekStart, 6);
  const title =
    view === "day"
      ? fmt(referenceDate, { weekday: "long", month: "long", day: "numeric" })
      : view === "week"
        ? `${fmt(weekStart, { month: "short", day: "numeric" })} – ${fmt(weekEnd, { month: "short", day: "numeric" })}`
        : fmt(referenceDate, { month: "long", year: "numeric" });
  const shortTitle =
    view === "day"
      ? fmt(referenceDate, { weekday: "short", month: "short", day: "numeric" })
      : view === "week"
        ? `${fmt(weekStart, { month: "short", day: "numeric" })} – ${
            weekStart.getMonth() === weekEnd.getMonth() ? weekEnd.getDate() : fmt(weekEnd, { month: "short", day: "numeric" })
          }`
        : fmt(referenceDate, { month: "short", year: "numeric" });

  const NAV_BTN = "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/10 hover:bg-black/5 active:bg-black/10 dark:border-white/15 dark:hover:bg-white/10";
  const ICON_BTN = "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 md:gap-2">
      {searchOpen ? (
        <div className="flex shrink-0 items-center gap-2">
          <input
            autoFocus
            type="search"
            value={searchText}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search name, address, city, phone…"
            className="h-9 min-w-0 flex-1 rounded-full border border-black/15 bg-transparent px-3.5 text-base outline-none focus:border-blue-600 md:text-sm dark:border-white/20"
          />
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              onSearchChange("");
            }}
            className="shrink-0 px-1 text-sm font-medium text-blue-600 dark:text-blue-400"
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-1 md:gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            {view === "list" ? (
              <p className="min-w-0 truncate text-sm font-semibold">All appointments</p>
            ) : (
              <>
                <button type="button" onClick={() => step(-1)} className={NAV_BTN} aria-label="Previous">
                  <ChevronIcon dir="left" />
                </button>
                <button
                  type="button"
                  onClick={() => setReferenceDate(new Date())}
                  className={cn("h-9 shrink-0 rounded-full border border-black/15 px-3 text-xs font-medium dark:border-white/20", isOnToday && "hidden md:block")}
                >
                  Today
                </button>
                <button type="button" onClick={() => step(1)} className={NAV_BTN} aria-label="Next">
                  <ChevronIcon dir="right" />
                </button>
                <p className="ml-0.5 min-w-0 truncate text-sm font-semibold">
                  <span className="md:hidden">{shortTitle}</span>
                  <span className="hidden md:inline">{title}</span>
                </p>
              </>
            )}
          </div>
          <div className="hidden shrink-0 rounded-full border border-black/15 p-0.5 md:inline-flex dark:border-white/20">
            {VIEWS.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={cn(
                  "h-7 rounded-full px-2.5 text-xs font-medium capitalize",
                  view === v ? "bg-black text-white dark:bg-white dark:text-black" : "text-black/70 dark:text-white/70"
                )}
              >
                {v}
              </button>
            ))}
          </div>
          {view === "day" && (
            <div className="hidden shrink-0 rounded-full border border-black/15 p-0.5 md:inline-flex dark:border-white/20">
              {(["list", "timeline"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDayMode(m)}
                  aria-label={m === "list" ? "Day as a list" : "Day as a timeline"}
                  title={m === "list" ? "List" : "Timeline"}
                  className={cn(
                    "flex h-7 w-8 items-center justify-center rounded-full",
                    dayMode === m ? "bg-black text-white dark:bg-white dark:text-black" : "text-black/60 dark:text-white/60"
                  )}
                >
                  {m === "list" ? <ListIcon /> : <ClockIcon />}
                </button>
              ))}
            </div>
          )}
          <div className="md:hidden">
            <ViewMenu
              label={view === "list" ? "All" : view}
              value={view === "day" ? `day-${dayMode}` : view}
              onChange={(v) => {
                if (v === "day-list" || v === "day-timeline") {
                  setView("day");
                  setDayMode(v === "day-list" ? "list" : "timeline");
                } else setView(v as View);
              }}
            />
          </div>
          <button
            type="button"
            onClick={onOpenFilters}
            aria-label="Filters"
            className={cn(ICON_BTN, filterCount > 0 ? "border-blue-600 bg-blue-600 text-white" : "border-black/15 dark:border-white/20")}
          >
            <FunnelIcon />
            {filterCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-white text-[10px] font-bold text-blue-600 ring-1 ring-blue-600">
                {filterCount}
              </span>
            )}
          </button>
          <button type="button" onClick={() => setSearchOpen(true)} aria-label="Search appointments" className={cn(ICON_BTN, "border-black/15 dark:border-white/20")}>
            <SearchIcon />
          </button>
          <button
            type="button"
            onClick={onAdd}
            aria-label="New appointment"
            className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 px-2 text-sm font-semibold text-white active:bg-blue-700 md:px-3.5 md:text-xs md:text-sm"
          >
            +<span className="hidden md:inline">&nbsp;New Appointment</span>
          </button>
        </div>
      )}

      <div ref={scrollRef} {...swipe} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {searchOpen ? (
          searching ? (
            listContent
          ) : (
            <p className="py-2 text-sm text-black/50 dark:text-white/50">Type to search every appointment.</p>
          )
        ) : view === "list" ? (
          listContent
        ) : view === "day" && dayMode === "list" ? (
          <div className="space-y-2 pb-2">
            {dayItems(referenceDate).length === 0 ? (
              <p className="py-2 text-sm text-black/50 dark:text-white/50">No appointments this day.</p>
            ) : (
              <p className="text-xs text-black/50 dark:text-white/50">
                {dayItems(referenceDate).length} appointment{dayItems(referenceDate).length === 1 ? "" : "s"}
              </p>
            )}
            {dayItems(referenceDate).map((a) => card(a))}
          </div>
        ) : view === "day" ? (
          <DayTimeline referenceDate={referenceDate} items={dayItems(referenceDate)} renderCard={(a) => card(a, true)} />
        ) : view === "week" ? (
          <>
            <div className="hidden sm:block">
              <div className="sticky top-0 z-10 grid grid-cols-7 gap-1 bg-white pb-1 dark:bg-neutral-950">
                {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((d) => (
                  <button
                    key={d.toISOString()}
                    type="button"
                    onClick={() => jumpToDay(d)}
                    className={cn("w-full rounded py-1 text-center text-xs font-medium", isSameDay(d, today) && "bg-blue-600 text-white")}
                  >
                    {fmt(d, { weekday: "short", month: "short", day: "numeric" })}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1 pb-2">
                {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((d) => (
                  <div key={d.toISOString()} className="min-h-[8rem] space-y-1 rounded-xl border border-black/10 p-1 dark:border-white/10">
                    {dayItems(d).map((a) => (
                      <WeekChip key={a.id} appointment={a} lead={leadById.get(a.lead_id)} status={statusById.get(a.status_id)} onSelect={onSelect} />
                    ))}
                  </div>
                ))}
              </div>
            </div>
            <div className="space-y-3 pb-2 sm:hidden">
              {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((d) => (
                <div key={d.toISOString()} data-has-items={dayItems(d).length > 0 ? "true" : "false"}>
                  <p className={cn("mb-1 text-xs font-semibold", isSameDay(d, today) ? "text-blue-600 dark:text-blue-400" : "text-black/60 dark:text-white/60")}>
                    {fmt(d, { weekday: "short", month: "short", day: "numeric" })}
                    {isSameDay(d, today) ? " · Today" : ""}
                  </p>
                  {dayItems(d).length === 0 ? (
                    <p className="text-sm text-black/40 dark:text-white/40">—</p>
                  ) : (
                    <div className="space-y-1.5">{dayItems(d).map((a) => card(a, true))}</div>
                  )}
                </div>
              ))}
            </div>
          </>
        ) : (
          <MonthGrid referenceDate={referenceDate} today={today} dayItems={dayItems} statusById={statusById} onPick={jumpToDay} />
        )}
      </div>
    </div>
  );
}

// One appointment as a card: time + status, customer, address, reps.
function AppointmentCard({
  appointment: a,
  lead,
  status,
  opener,
  closer,
  onSelect,
  dense,
}: {
  appointment: Appointment;
  lead: AppointmentLead | undefined;
  status: AppointmentStatus | undefined;
  opener: string;
  closer: string;
  onSelect: (id: string) => void;
  dense: boolean;
}) {
  const color = status?.color ?? "#6B7280";
  const address = lead ? [lead.address_line, [lead.city, lead.state].filter(Boolean).join(", ")].filter(Boolean).join(", ") : "";
  return (
    <button
      type="button"
      onClick={() => onSelect(a.id)}
      className={cn(
        "flex w-full items-stretch gap-3 rounded-xl border border-black/10 text-left active:bg-black/5 dark:border-white/10 dark:active:bg-white/5",
        dense ? "p-2" : "p-3"
      )}
    >
      <span className="w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="text-sm font-semibold">{timeOf(a.scheduled_at)}</span>
          {status && (
            <span className="truncate rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ backgroundColor: `${color}22`, color }}>
              {status.name}
            </span>
          )}
        </span>
        <span className="mt-0.5 block truncate text-sm font-medium">
          {lead ? [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unknown lead" : "Unknown lead"}
        </span>
        {address && <span className="block truncate text-xs text-black/60 dark:text-white/60">{address}</span>}
        {(opener || closer) && (
          <span className="block truncate text-xs text-black/50 dark:text-white/50">
            {[opener && `Opener: ${opener}`, closer && `Closer: ${closer}`].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
    </button>
  );
}

function WeekChip({
  appointment: a,
  lead,
  status,
  onSelect,
}: {
  appointment: Appointment;
  lead: AppointmentLead | undefined;
  status: AppointmentStatus | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(a.id)}
      className="block w-full overflow-hidden rounded-lg px-1.5 py-1 text-left text-white shadow-sm active:opacity-80"
      style={{ backgroundColor: status?.color ?? "#6B7280" }}
    >
      <span className="block text-[11px] font-semibold">{timeOf(a.scheduled_at)}</span>
      <span className="block truncate text-xs">{lead ? [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unknown" : "Unknown"}</span>
    </button>
  );
}

// The day as hour rows (all 24, opened at 7 AM or the first appointment if
// earlier), with that hour's appointments as cards.
function DayTimeline({
  referenceDate,
  items,
  renderCard,
}: {
  referenceDate: Date;
  items: Appointment[];
  renderCard: (a: Appointment) => React.ReactNode;
}) {
  const DEFAULT_START_HOUR = 7;
  const earliest = items.length > 0 ? new Date(items[0].scheduled_at).getHours() : DEFAULT_START_HOUR;
  const targetHour = Math.min(DEFAULT_START_HOUR, earliest);
  const hourRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  useEffect(() => {
    hourRefs.current.get(targetHour)?.scrollIntoView({ block: "start" });
  }, [referenceDate, targetHour]);

  function hourLabel(hour: number): string {
    const d = new Date();
    d.setHours(hour, 0, 0, 0);
    return d.toLocaleTimeString(undefined, { hour: "numeric" });
  }

  return (
    <div className="rounded-xl border border-black/10 dark:border-white/10">
      {Array.from({ length: 24 }, (_, hour) => {
        const inHour = items.filter((a) => new Date(a.scheduled_at).getHours() === hour);
        return (
          <div
            key={hour}
            ref={(el) => {
              if (el) hourRefs.current.set(hour, el);
              else hourRefs.current.delete(hour);
            }}
            className="flex min-h-[52px] gap-2 border-t border-black/5 py-1.5 pr-2 first:border-t-0 dark:border-white/10"
          >
            <span className="w-14 shrink-0 pt-1 text-right text-[10px] text-black/40 dark:text-white/40">{hourLabel(hour)}</span>
            <div className="min-w-0 flex-1 space-y-1">{inHour.map(renderCard)}</div>
          </div>
        );
      })}
    </div>
  );
}

function MonthGrid({
  referenceDate,
  today,
  dayItems,
  statusById,
  onPick,
}: {
  referenceDate: Date;
  today: Date;
  dayItems: (d: Date) => Appointment[];
  statusById: Map<string, AppointmentStatus>;
  onPick: (d: Date) => void;
}) {
  const gridStart = startOfWeek(new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 1));
  return (
    <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-black/10 bg-black/10 dark:border-white/10 dark:bg-white/10">
      {WEEKDAY_LABELS.map((d, i) => (
        <div key={i} className="bg-white py-1 text-center text-[11px] font-medium text-black/50 dark:bg-neutral-950 dark:text-white/50">
          {d}
        </div>
      ))}
      {Array.from({ length: 42 }, (_, i) => addDays(gridStart, i)).map((d) => {
        const list = dayItems(d);
        return (
          <button
            key={d.toISOString()}
            type="button"
            onClick={() => onPick(d)}
            className={cn(
              "flex min-h-[4.2rem] flex-col items-start gap-0.5 bg-white p-1 text-left dark:bg-neutral-950",
              d.getMonth() !== referenceDate.getMonth() && "opacity-40"
            )}
          >
            <span className={cn("rounded-full px-1.5 text-xs font-medium", isSameDay(d, today) && "bg-blue-600 text-white")}>{d.getDate()}</span>
            <span className="flex flex-wrap gap-0.5">
              {list.slice(0, 6).map((a) => (
                <span key={a.id} className="h-2 w-2 rounded-full" style={{ backgroundColor: statusById.get(a.status_id)?.color ?? "#6B7280" }} />
              ))}
            </span>
            {list.length > 0 && <span className="text-[10px] text-black/60 dark:text-white/60">{list.length}</span>}
          </button>
        );
      })}
    </div>
  );
}

// Small custom menu (not a native <select>: iOS zooms in on those).
function ViewMenu({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-8 items-center gap-1 rounded-full border border-black/15 px-2.5 text-xs font-medium capitalize dark:border-white/20"
      >
        {label}
        <span className="text-[9px] opacity-70">▼</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div role="menu" className="absolute right-0 z-30 mt-1 w-44 overflow-hidden rounded-xl border border-black/10 bg-white py-1 shadow-lg dark:border-white/15 dark:bg-neutral-900">
            {PHONE_VIEW_OPTIONS.map((o) => (
              <button
                key={o.value}
                type="button"
                role="menuitem"
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className={cn("block w-full px-3 py-2.5 text-left text-sm active:bg-black/5 dark:active:bg-white/10", value === o.value && "font-semibold text-blue-600 dark:text-blue-400")}
              >
                {o.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ListIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-4 w-4" aria-hidden>
      <path d="M7 5h10M7 10h10M7 15h10M3 5h.01M3 10h.01M3 15h.01" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-4 w-4" aria-hidden>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.5 2" />
    </svg>
  );
}

function FunnelIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5" aria-hidden>
      <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h11A1.5 1.5 0 0 1 17 4.5v1.1a1.5 1.5 0 0 1-.44 1.06L12 11.2v4.3a1 1 0 0 1-1.45.9l-2-1A1 1 0 0 1 8 14.5v-3.3L3.44 6.66A1.5 1.5 0 0 1 3 5.6V4.5Z" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4" aria-hidden>
      <circle cx="8.5" cy="8.5" r="5.5" />
      <path d="m13 13 4 4" strokeLinecap="round" />
    </svg>
  );
}

function ChevronIcon({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden>
      <path d={dir === "left" ? "M12.5 4.5 7 10l5.5 5.5" : "M7.5 4.5 13 10l-5.5 5.5"} />
    </svg>
  );
}
