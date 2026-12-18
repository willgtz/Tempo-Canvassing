"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/components/ui/cn";
import { addDays, formatDateOnly, formatDay, formatLongDay, formatRange, formatTime, laDate, laToUtc } from "@/lib/site-surveys/time";
import type { Slot } from "@/lib/site-surveys/types";
import { bookSurvey, getBookingOptions, rescheduleSurvey, type BookInput, type BookingOptions, type BookResult } from "../actions";
import { newIdempotencyKey } from "./bits";

export type BookingTarget =
  | {
      kind: "book";
      appointmentId: string | null;
      unlinked?: BookInput["unlinked"];
      summary: { name: string | null; address: string | null; email: string | null };
    }
  | { kind: "reschedule"; surveyId: string; summary: { name: string | null; address: string | null; email: string | null } };

const WINDOW_DAYS = 14;

// Pick a time, confirm, book. Reps and admins pick from open slots
// (never today); the tech can type any date and time.
export function BookingFlow({ target, onDone }: { target: BookingTarget; onDone: (surveyId: string) => void }) {
  const [options, setOptions] = useState<BookingOptions | null>(null);
  const [windowStart, setWindowStart] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null); // ISO start
  const [step, setStep] = useState<"pick" | "confirm">("pick");
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<{ code: "overlap" | "outside"; text: string; overlaps?: { start: string; end: string; name: string | null }[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [outsideMode, setOutsideMode] = useState(false); // admin: any time
  const [customTime, setCustomTime] = useState("09:00");
  const [customerEmail, setCustomerEmail] = useState(target.summary.email ?? "");
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [isSubmitting, startSubmit] = useTransition();

  const excludeId = target.kind === "reschedule" ? target.surveyId : undefined;

  const load = useCallback(
    async (start: string | null, keepDate = false) => {
      setLoading(true);
      const from = start ?? laDate(new Date());
      const res = await getBookingOptions(from, addDays(from, WINDOW_DAYS - 1), excludeId);
      setOptions(res);
      const effectiveStart = start ?? res.earliestDate ?? from;
      setWindowStart(effectiveStart);
      if (!keepDate) {
        // Open on the earliest open slot's day (tomorrow for reps).
        setSelectedDate(res.slots[0] ? laDate(new Date(res.slots[0].start)) : effectiveStart);
      }
      setLoading(false);
    },
    [excludeId]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load(null);
  }, [load]);

  const viewer = options?.viewer ?? "rep";
  const isTech = viewer === "tech";
  const lastDate = options?.lastDate;
  const days = useMemo(() => {
    if (!windowStart) return [];
    return Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(windowStart, i)).filter((d) => isTech || !lastDate || d <= lastDate);
  }, [windowStart, isTech, lastDate]);

  const slotsByDay = useMemo(() => {
    const map = new Map<string, Slot[]>();
    for (const s of options?.slots ?? []) {
      const d = laDate(new Date(s.start));
      map.set(d, [...(map.get(d) ?? []), s]);
    }
    return map;
  }, [options]);

  const earliestSlot = options?.slots[0]?.start ?? null;
  const daySlots = selectedDate ? (slotsByDay.get(selectedDate) ?? []) : [];
  const slotMinutes = options?.slotMinutes ?? 60;
  const arrivalMinutes = options?.arrivalMinutes ?? 120;

  function chooseCustom() {
    if (!selectedDate || !customTime) return;
    setChosen(laToUtc(selectedDate, customTime).toISOString());
    setError(null);
    setWarning(null);
    setStep("confirm");
  }

  function handleResult(res: BookResult) {
    if (res.ok) {
      onDone(res.surveyId);
      return;
    }
    if (res.code === "overlap" || res.code === "outside") {
      setWarning({ code: res.code, text: res.error, overlaps: res.overlaps });
      return;
    }
    setError(res.error);
    if (res.code === "slot_taken") {
      setStep("pick");
      setChosen(null);
      void load(windowStart, true);
    }
  }

  function submit(force?: "overlap" | "outside") {
    if (!chosen) return;
    setError(null);
    startSubmit(async () => {
      const common = {
        start: chosen,
        allowOutside: outsideMode || force === "outside",
        confirmOverlap: force === "overlap",
      };
      const res =
        target.kind === "book"
          ? await bookSurvey({
              ...common,
              appointmentId: target.appointmentId,
              unlinked: target.unlinked ?? null,
              idempotencyKey,
              customerEmail: viewer !== "rep" ? customerEmail : null,
            })
          : await rescheduleSurvey({ ...common, surveyId: target.surveyId });
      handleResult(res);
    });
  }

  if (loading && !options) {
    return <p className="py-8 text-center text-sm text-black/50 dark:text-white/50">Loading open times…</p>;
  }
  if (options && !options.ok) {
    return <p className="py-6 text-sm text-red-600 dark:text-red-400">{options.error}</p>;
  }

  if (step === "confirm" && chosen) {
    const end = new Date(new Date(chosen).getTime() + slotMinutes * 60000).toISOString();
    const arrivalEnd = new Date(new Date(chosen).getTime() + arrivalMinutes * 60000).toISOString();
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-black/10 p-4 dark:border-white/10">
          <p className="text-xs font-medium uppercase tracking-wide text-black/50 dark:text-white/50">
            {target.kind === "book" ? "Site survey" : "New time"}
          </p>
          <p className="mt-1 text-lg font-semibold">{formatLongDay(chosen)}</p>
          <p className="text-base">Arrival between {formatRange(chosen, arrivalEnd)}</p>
          {viewer !== "rep" && (
            <p className="mt-1 text-xs text-black/50 dark:text-white/50">
              Tech calendar: {formatTime(chosen)}–{formatTime(end)}
            </p>
          )}
          <div className="mt-3 space-y-0.5 text-sm text-black/70 dark:text-white/70">
            {target.summary.name && <p>{target.summary.name}</p>}
            {target.summary.address && <p>{target.summary.address}</p>}
          </div>
        </div>

        {target.kind === "book" &&
          (viewer === "rep" ? (
            <p className="text-xs text-black/60 dark:text-white/60">
              {target.summary.email ? `Confirmation email goes to ${target.summary.email} (from the signed HIC).` : "No customer email on file."}
            </p>
          ) : (
            <label className="block space-y-1">
              <span className="text-xs font-medium">Customer email (for the confirmation)</span>
              <Input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="name@example.com" className="w-full" />
            </label>
          ))}

        {warning && (
          <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <p className="font-medium text-amber-800 dark:text-amber-300">{warning.text}</p>
            {warning.overlaps?.map((o, i) => (
              <p key={i} className="text-xs text-amber-800/80 dark:text-amber-300/80">
                {formatTime(o.start)}–{formatTime(o.end)} · {o.name ?? "Survey"}
              </p>
            ))}
            <Button type="button" size="md" disabled={isSubmitting} onClick={() => submit(warning.code)} className="w-full">
              {isSubmitting ? "Booking…" : "Book anyway"}
            </Button>
          </div>
        )}
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        <div className="flex gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            disabled={isSubmitting}
            onClick={() => {
              setStep("pick");
              setWarning(null);
              setError(null);
            }}
            className="flex-1"
          >
            Back
          </Button>
          {!warning && (
            <Button type="button" size="lg" disabled={isSubmitting} onClick={() => submit()} className="flex-[2]">
              {isSubmitting ? "Saving…" : target.kind === "book" ? "Confirm survey" : "Confirm new time"}
            </Button>
          )}
        </div>
        {isSubmitting && <p className="text-center text-xs text-black/50 dark:text-white/50">Saving — it&apos;s safe to tap again if your signal drops.</p>}
      </div>
    );
  }

  const canGoBack = windowStart && options && (isTech ? windowStart > laDate(new Date()) : windowStart > options.earliestDate);
  const canGoForward = windowStart && options && (isTech || addDays(windowStart, WINDOW_DAYS) <= options.lastDate);

  return (
    <div className="space-y-4">
      {error && <p className="rounded-lg bg-red-600/10 p-2.5 text-sm text-red-700 dark:text-red-300">{error}</p>}

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={!canGoBack || loading}
          onClick={() => windowStart && load(addDays(windowStart, -WINDOW_DAYS))}
          className="rounded-full px-3 py-2 text-sm font-medium text-blue-600 disabled:opacity-30 dark:text-blue-400"
        >
          ‹ Earlier
        </button>
        <span className="text-xs text-black/50 dark:text-white/50">{loading ? "Loading…" : isTech ? "Any day" : "Tomorrow at the earliest"}</span>
        <button
          type="button"
          disabled={!canGoForward || loading}
          onClick={() => windowStart && load(addDays(windowStart, WINDOW_DAYS))}
          className="rounded-full px-3 py-2 text-sm font-medium text-blue-600 disabled:opacity-30 dark:text-blue-400"
        >
          Later ›
        </button>
      </div>

      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {days.map((d) => {
          const count = slotsByDay.get(d)?.length ?? 0;
          const active = d === selectedDate;
          const label = formatDateOnly(d).split(", ");
          return (
            <button
              key={d}
              type="button"
              onClick={() => setSelectedDate(d)}
              className={cn(
                "flex min-w-[3.6rem] shrink-0 flex-col items-center rounded-xl border px-2 py-2 text-xs",
                active
                  ? "border-blue-600 bg-blue-600 text-white"
                  : count
                    ? "border-black/15 dark:border-white/20"
                    : "border-black/5 text-black/35 dark:border-white/10 dark:text-white/35"
              )}
            >
              <span className="font-medium">{label[0]}</span>
              <span className="text-sm font-semibold">{label[1]?.split(" ")[1]}</span>
              <span className={cn("mt-0.5 text-[10px]", active ? "text-white/80" : "")}>{count ? `${count} open` : "—"}</span>
            </button>
          );
        })}
      </div>

      {selectedDate && (
        <div className="space-y-2">
          <p className="text-sm font-medium">{formatLongDay(laToUtc(selectedDate, "12:00"))}</p>
          {daySlots.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {daySlots.map((s) => {
                const isEarliest = s.start === earliestSlot;
                const arrivalEnd = new Date(new Date(s.start).getTime() + arrivalMinutes * 60000).toISOString();
                return (
                  <button
                    key={s.start}
                    type="button"
                    onClick={() => {
                      setChosen(s.start);
                      setError(null);
                      setWarning(null);
                      setStep("confirm");
                    }}
                    className={cn(
                      "flex items-center justify-between rounded-xl border px-4 py-3 text-left active:scale-[0.99]",
                      isEarliest ? "border-blue-600 bg-blue-600/5 dark:border-blue-400" : "border-black/15 dark:border-white/20"
                    )}
                  >
                    <span>
                      <span className="block text-base font-semibold">{formatTime(s.start)}</span>
                      <span className="block text-xs text-black/60 dark:text-white/60">Arrival {formatRange(s.start, arrivalEnd)}</span>
                    </span>
                    {isEarliest && <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-semibold text-white">Earliest</span>}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-black/50 dark:text-white/50">No open times this day{isTech ? " — pick any time below." : "."}</p>
          )}
        </div>
      )}

      {(isTech || viewer === "admin") && selectedDate && (
        <div className="space-y-2 rounded-xl border border-dashed border-black/15 p-3 dark:border-white/20">
          {viewer === "admin" && !outsideMode ? (
            <button type="button" onClick={() => setOutsideMode(true)} className="text-sm font-medium text-blue-600 dark:text-blue-400">
              Book a time outside availability…
            </button>
          ) : (
            <>
              <p className="text-xs font-medium">
                {isTech ? "Or pick any time" : "Outside availability"} on {formatDay(laToUtc(selectedDate, "12:00"))}
              </p>
              {viewer === "admin" && (
                <p className="text-xs text-amber-700 dark:text-amber-400">This time isn&apos;t in the tech&apos;s availability.</p>
              )}
              <div className="flex gap-2">
                {isTech && (
                  <Input type="date" value={selectedDate} onChange={(e) => e.target.value && setSelectedDate(e.target.value)} className="flex-1" />
                )}
                <Input type="time" step={900} value={customTime} onChange={(e) => setCustomTime(e.target.value)} className="flex-1" />
                <Button type="button" variant="secondary" size="md" onClick={chooseCustom}>
                  Use
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
