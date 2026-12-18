"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";
import type { Appointment, AppointmentAssignment, AppointmentLead, AppointmentStatus } from "./types";

// Mirrors AppointmentsCalendarView.swift's exact three sub-modes and
// behavior (iOS has no built-in calendar-grid component either — this is
// a from-scratch port, not wrapping some date-picker library). Kept
// deliberately simple to match: month shows a status-colored dot per
// appointment, week shows compact colored chips per day, day buckets
// appointments into hour rows rather than positioning by exact minute.
type SubMode = "day" | "week" | "month";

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
function isToday(d: Date): boolean {
  return isSameDay(d, new Date());
}

export function AppointmentsCalendar({
  appointments,
  statuses,
  leadById,
  assignments = [],
  onSelect,
  className,
}: {
  appointments: Appointment[];
  statuses: AppointmentStatus[];
  leadById: Map<string, AppointmentLead>;
  // Opener/closer names for the Day list cards.
  assignments?: AppointmentAssignment[];
  onSelect: (appointmentId: string) => void;
  className?: string;
}) {
  const [subMode, setSubMode] = useState<SubMode>("day");
  // Day opens as a list of that day's appointments; the hour grid is one
  // tap away (same as the site survey calendar).
  const [dayMode, setDayMode] = useState<"list" | "timeline">("list");
  const [referenceDate, setReferenceDate] = useState(() => new Date());

  function step(direction: number) {
    if (subMode === "day") setReferenceDate((d) => addDays(d, direction));
    else if (subMode === "week") setReferenceDate((d) => addDays(d, direction * 7));
    else setReferenceDate((d) => addMonths(d, direction));
  }

  function jumpToDay(day: Date) {
    setReferenceDate(day);
    setSubMode("day");
  }

  const statusColor = (statusId: string) => statuses.find((s) => s.id === statusId)?.color ?? "#6B7280";

  let periodTitle: string;
  if (subMode === "day") {
    periodTitle = referenceDate.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  } else if (subMode === "week") {
    const start = startOfWeek(referenceDate);
    const end = addDays(start, 6);
    periodTitle = `${start.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${end.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  } else {
    periodTitle = referenceDate.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }

  return (
    // flex-col + min-h-0 (not just a plain box) so this can genuinely
    // participate in a flex-grow height chain from callers that need the
    // calendar to fill available space with its own internal scroll —
    // see the className usage on the rep Appointments page.
    <div className={cn("duo-calendar flex min-h-0 flex-col rounded-lg border border-black/10 dark:border-white/10", className)}>
      <div className="duo-calendar-modes flex shrink-0 gap-1 border-b border-black/10 p-2 dark:border-white/10">
        {(["day", "week", "month"] as const).map((mode) => (
          <button
            key={mode}
            onClick={() => setSubMode(mode)}
            className={`flex-1 rounded px-2 py-1 text-xs font-medium capitalize ${
              subMode === mode
                ? "bg-black text-white dark:bg-white dark:text-black"
                : "text-black/60 hover:bg-black/5 dark:text-white/60 dark:hover:bg-white/5"
            }`}
          >
            {mode}
          </button>
        ))}
        {subMode === "day" && (
          <div className="flex shrink-0 rounded border border-black/10 dark:border-white/15">
            {(["list", "timeline"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setDayMode(m)}
                aria-label={m === "list" ? "Day as a list" : "Day as a timeline"}
                title={m === "list" ? "List" : "Timeline"}
                className={cn(
                  "flex w-8 items-center justify-center rounded py-1",
                  dayMode === m ? "bg-black text-white dark:bg-white dark:text-black" : "text-black/60 hover:bg-black/5 dark:text-white/60 dark:hover:bg-white/5"
                )}
              >
                {m === "list" ? <ListIcon /> : <ClockIcon />}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="duo-calendar-period flex shrink-0 items-center justify-between border-b border-black/10 px-3 py-2 dark:border-white/10">
        <button onClick={() => step(-1)} className="p-1 text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white" aria-label="Previous">
          ‹
        </button>
        <div className="duo-calendar-title text-center">
          <p className="text-sm font-semibold">{periodTitle}</p>
          <button
            onClick={() => setReferenceDate(new Date())}
            className="text-xs text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
          >
            Today
          </button>
        </div>
        <button onClick={() => step(1)} className="p-1 text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white" aria-label="Next">
          ›
        </button>
      </div>

      {subMode === "month" && (
        <MonthGrid referenceDate={referenceDate} appointments={appointments} statusColor={statusColor} onSelectDay={jumpToDay} />
      )}
      {subMode === "week" && (
        <WeekGrid
          referenceDate={referenceDate}
          appointments={appointments}
          leadById={leadById}
          statusColor={statusColor}
          onSelect={onSelect}
          onSelectDay={jumpToDay}
        />
      )}
      {subMode === "day" && dayMode === "list" && (
        <DayList
          referenceDate={referenceDate}
          appointments={appointments}
          leadById={leadById}
          statuses={statuses}
          assignments={assignments}
          onSelect={onSelect}
        />
      )}
      {subMode === "day" && dayMode === "timeline" && (
        <DayGrid referenceDate={referenceDate} appointments={appointments} leadById={leadById} statusColor={statusColor} onSelect={onSelect} />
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

// One day's appointments as cards in time order: time and status, customer
// and address, and who's opening/closing.
function DayList({
  referenceDate,
  appointments,
  leadById,
  statuses,
  assignments,
  onSelect,
}: {
  referenceDate: Date;
  appointments: Appointment[];
  leadById: Map<string, AppointmentLead>;
  statuses: AppointmentStatus[];
  assignments: AppointmentAssignment[];
  onSelect: (id: string) => void;
}) {
  const dayAppointments = appointments
    .filter((a) => isSameDay(new Date(a.scheduled_at), referenceDate))
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  const names = (id: string, role: "opener" | "closer") =>
    assignments
      .filter((x) => x.appointment_id === id && x.role === role)
      .map((x) => x.full_name)
      .join(", ");

  return (
    <div className="min-h-0 max-h-[85vh] flex-1 space-y-2 overflow-y-auto p-2">
      {dayAppointments.length === 0 ? (
        <p className="p-2 text-sm text-black/50 dark:text-white/50">No appointments this day.</p>
      ) : (
        <p className="px-1 text-xs text-black/50 dark:text-white/50">
          {dayAppointments.length} appointment{dayAppointments.length === 1 ? "" : "s"}
        </p>
      )}
      {dayAppointments.map((a) => {
        const lead = leadById.get(a.lead_id);
        const status = statuses.find((s) => s.id === a.status_id);
        const color = status?.color ?? "#6B7280";
        const opener = names(a.id, "opener");
        const closer = names(a.id, "closer");
        const address = lead ? [lead.address_line, [lead.city, lead.state].filter(Boolean).join(", ")].filter(Boolean).join(", ") : "";
        return (
          <button
            key={a.id}
            onClick={() => onSelect(a.id)}
            className="flex w-full items-stretch gap-3 rounded-xl border border-black/10 p-3 text-left active:bg-black/5 dark:border-white/10 dark:active:bg-white/5"
          >
            <span className="w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="text-sm font-semibold">
                  {new Date(a.scheduled_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                </span>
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
      })}
    </div>
  );
}

function MonthGrid({
  referenceDate,
  appointments,
  statusColor,
  onSelectDay,
}: {
  referenceDate: Date;
  appointments: Appointment[];
  statusColor: (statusId: string) => string;
  onSelectDay: (day: Date) => void;
}) {
  const firstOfMonth = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 1);
  const gridStart = startOfWeek(firstOfMonth);
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));

  return (
    <div className="grid min-h-0 max-h-[85vh] flex-1 auto-rows-min grid-cols-7 gap-0.5 overflow-y-auto p-2">
      {WEEKDAY_LABELS.map((label, i) => (
        <div key={i} className="py-1 text-center text-xs font-semibold text-black/40 dark:text-white/40">
          {label}
        </div>
      ))}
      {days.map((day) => {
        const isCurrentMonth = day.getMonth() === referenceDate.getMonth();
        const dots = appointments.filter((a) => isSameDay(new Date(a.scheduled_at), day)).slice(0, 4);
        return (
          <button
            key={day.toISOString()}
            onClick={() => onSelectDay(day)}
            className="flex flex-col items-center gap-1 rounded py-1.5 hover:bg-black/5 dark:hover:bg-white/5"
          >
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full text-sm ${
                isToday(day)
                  ? "bg-black text-white dark:bg-white dark:text-black"
                  : isCurrentMonth
                    ? "text-black dark:text-white"
                    : "text-black/30 dark:text-white/30"
              }`}
            >
              {day.getDate()}
            </span>
            <span className="flex h-1.5 gap-0.5">
              {dots.map((a) => (
                <span key={a.id} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: statusColor(a.status_id) }} />
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function WeekGrid({
  referenceDate,
  appointments,
  leadById,
  statusColor,
  onSelect,
  onSelectDay,
}: {
  referenceDate: Date;
  appointments: Appointment[];
  leadById: Map<string, AppointmentLead>;
  statusColor: (statusId: string) => string;
  onSelect: (id: string) => void;
  onSelectDay: (day: Date) => void;
}) {
  const start = startOfWeek(referenceDate);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));

  return (
    <div className="grid min-h-0 max-h-[85vh] flex-1 auto-rows-min grid-cols-7 gap-1 overflow-y-auto p-2">
      {days.map((day) => {
        const dayAppointments = appointments
          .filter((a) => isSameDay(new Date(a.scheduled_at), day))
          .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
        return (
          <div key={day.toISOString()} className="space-y-1">
            <button onClick={() => onSelectDay(day)} className="w-full text-center">
              <p className="text-xs text-black/40 dark:text-white/40">{day.toLocaleDateString(undefined, { weekday: "narrow" })}</p>
              <span
                className={`mx-auto flex h-6 w-6 items-center justify-center rounded-full text-sm font-semibold ${
                  isToday(day) ? "bg-black text-white dark:bg-white dark:text-black" : ""
                }`}
              >
                {day.getDate()}
              </span>
            </button>
            <div className="space-y-1">
              {dayAppointments.map((a) => {
                const lead = leadById.get(a.lead_id);
                return (
                  <button
                    key={a.id}
                    onClick={() => onSelect(a.id)}
                    title={lead ? [lead.first_name, lead.last_name].filter(Boolean).join(" ") : undefined}
                    className="h-4 w-full rounded"
                    style={{ backgroundColor: statusColor(a.status_id) }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DayGrid({
  referenceDate,
  appointments,
  leadById,
  statusColor,
  onSelect,
}: {
  referenceDate: Date;
  appointments: Appointment[];
  leadById: Map<string, AppointmentLead>;
  statusColor: (statusId: string) => string;
  onSelect: (id: string) => void;
}) {
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const dayAppointments = appointments
    .filter((a) => isSameDay(new Date(a.scheduled_at), referenceDate))
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));

  function hourLabel(hour: number): string {
    const d = new Date();
    d.setHours(hour, 0, 0, 0);
    return d.toLocaleTimeString(undefined, { hour: "numeric" });
  }

  // The grid always renders the full 24 hours (so an unusually early/late
  // appointment is still reachable by scrolling) but starts scrolled to a
  // sensible hour instead of midnight — every mainstream calendar app
  // (Google/Apple Calendar) does this same "full day grid, pre-scrolled
  // to something relevant" rather than hiding hours outright. Scrolls to
  // 7am by default, or earlier if the day's first appointment starts
  // before that, so a genuinely early appointment is visible immediately
  // too, not just the fixed default.
  const DEFAULT_START_HOUR = 7;
  const earliestAppointmentHour =
    dayAppointments.length > 0 ? new Date(dayAppointments[0].scheduled_at).getHours() : DEFAULT_START_HOUR;
  const targetHour = Math.min(DEFAULT_START_HOUR, earliestAppointmentHour);

  const hourRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  useEffect(() => {
    hourRefs.current.get(targetHour)?.scrollIntoView({ block: "start" });
  }, [referenceDate, targetHour]);

  return (
    <div className="min-h-0 max-h-[85vh] flex-1 overflow-y-auto p-2">
      {hours.map((hour) => {
        const inHour = dayAppointments.filter((a) => new Date(a.scheduled_at).getHours() === hour);
        return (
          <div
            key={hour}
            ref={(el) => {
              if (el) hourRefs.current.set(hour, el);
              else hourRefs.current.delete(hour);
            }}
            className="flex min-h-[44px] gap-2 border-t border-black/5 py-1.5 dark:border-white/10"
          >
            <span className="w-14 shrink-0 pt-1 text-right text-xs text-black/40 dark:text-white/40">{hourLabel(hour)}</span>
            <div className="flex-1 space-y-1">
              {inHour.map((a) => {
                const lead = leadById.get(a.lead_id);
                return (
                  <button
                    key={a.id}
                    onClick={() => onSelect(a.id)}
                    className="flex w-full items-center gap-2 rounded-lg bg-black/5 px-2 py-1.5 text-left text-sm dark:bg-white/10"
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: statusColor(a.status_id) }} />
                    <span className="flex-1 truncate">{lead ? [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unknown lead" : "Unknown lead"}</span>
                    <span className="shrink-0 text-xs text-black/40 dark:text-white/40">
                      {new Date(a.scheduled_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
