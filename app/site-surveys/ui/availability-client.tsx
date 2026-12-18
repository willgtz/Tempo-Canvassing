"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/components/ui/cn";
import { candidateStarts, type AvailabilityData } from "@/lib/site-surveys/availability";
import { addDays, formatDateOnly, formatDay, formatTime, formatTimeOnly, laDate, laTime, minutesToTime, timeToMinutes, weekday } from "@/lib/site-surveys/time";
import { MODE_LABEL, type SiteSurveySettings } from "@/lib/site-surveys/types";
import {
  addBlock,
  copyOpenSlots,
  deleteBlock,
  saveTemplate,
  saveWeeklyHours,
  setOpenSlots,
  setSlotOverride,
  type BlockInput,
} from "../availability/actions";
import { Sheet } from "./sheet";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// Mon-first display order.
const ORDER = [1, 2, 3, 4, 5, 6, 0];
// 30-minute steps, 5:00 AM – 10:00 PM.
const TIMES = Array.from({ length: 35 }, (_, i) => minutesToTime(300 + i * 30));

function TimeSelect({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className={cn("min-w-0", className)}>
      {!TIMES.includes(value) && <option value={value}>{formatTimeOnly(value)}</option>}
      {TIMES.map((t) => (
        <option key={t} value={t}>
          {formatTimeOnly(t)}
        </option>
      ))}
    </Select>
  );
}

export function AvailabilityClient({
  technician,
  settings,
  data,
  today,
  isAdmin,
}: {
  technician: { id: string; full_name: string };
  settings: SiteSurveySettings;
  data: AvailabilityData;
  today: string;
  isAdmin: boolean;
}) {
  const mode = settings.availability_mode;
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">{isAdmin ? `${technician.full_name}'s availability` : "My Availability"}</h1>
        <p className="text-sm text-black/60 dark:text-white/60">
          Mode: {MODE_LABEL[mode]}
          {isAdmin ? " (change it in Survey Settings)" : ""}. Reps only see open times; booked surveys never move when this changes.
        </p>
      </div>
      {mode === "weekly" && <WeeklyMode technicianId={technician.id} data={data} today={today} />}
      {mode === "open_slots" && <OpenSlotsMode technicianId={technician.id} data={data} today={today} slotMinutes={settings.slot_minutes} />}
      {mode === "template" && <TemplateMode technicianId={technician.id} data={data} today={today} slotMinutes={settings.slot_minutes} />}
    </div>
  );
}

// ── mode 1 ─────────────────────────────────────────────────────────────

function WeeklyMode({ technicianId, data, today }: { technicianId: string; data: AvailabilityData; today: string }) {
  const [tab, setTab] = useState<"hours" | "off">("hours");
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-full border border-black/15 p-0.5 dark:border-white/20">
        {(["hours", "off"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-medium",
              tab === t ? "bg-black text-white dark:bg-white dark:text-black" : "text-black/70 dark:text-white/70"
            )}
          >
            {t === "hours" ? "Weekly hours" : "Time off"}
          </button>
        ))}
      </div>
      {tab === "hours" ? <WeeklyHours technicianId={technicianId} rules={data.rules} /> : <TimeOff technicianId={technicianId} data={data} today={today} />}
    </div>
  );
}

type Range = { start_time: string; end_time: string };

function WeeklyHours({ technicianId, rules }: { technicianId: string; rules: AvailabilityData["rules"] }) {
  const router = useRouter();
  const initial = useMemo(() => {
    const byDay: Record<number, Range[]> = {};
    for (let d = 0; d < 7; d++) byDay[d] = [];
    for (const r of rules) byDay[r.weekday].push({ start_time: r.start_time, end_time: r.end_time });
    for (let d = 0; d < 7; d++) byDay[d].sort((a, b) => a.start_time.localeCompare(b.start_time));
    return byDay;
  }, [rules]);
  const [days, setDays] = useState(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isSaving, startSaving] = useTransition();

  const update = (d: number, next: Range[]) => {
    setMessage(null);
    setDays((prev) => ({ ...prev, [d]: next }));
  };

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-black/10 rounded-xl border border-black/10 dark:divide-white/10 dark:border-white/10">
        {ORDER.map((d) => {
          const on = days[d].length > 0;
          return (
            <li key={d} className="space-y-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="w-10 font-medium">{DAYS[d]}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={() => update(d, on ? [] : [{ start_time: "08:00", end_time: "16:00" }])}
                  className={cn("relative h-7 w-12 shrink-0 rounded-full transition-colors", on ? "bg-green-600" : "bg-black/20 dark:bg-white/20")}
                >
                  <span className={cn("absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all", on ? "left-[1.4rem]" : "left-0.5")} />
                </button>
                <span className="flex-1 text-right text-xs text-black/50 dark:text-white/50">{on ? "Working" : "Off"}</span>
              </div>
              {days[d].map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <TimeSelect value={r.start_time} onChange={(v) => update(d, days[d].map((x, j) => (j === i ? { ...x, start_time: v } : x)))} className="flex-1" />
                  <span className="text-black/40 dark:text-white/40">–</span>
                  <TimeSelect value={r.end_time} onChange={(v) => update(d, days[d].map((x, j) => (j === i ? { ...x, end_time: v } : x)))} className="flex-1" />
                  <button
                    type="button"
                    aria-label="Remove hours"
                    onClick={() => update(d, days[d].filter((_, j) => j !== i))}
                    className="rounded-full px-2 py-1 text-black/40 hover:bg-black/5 dark:text-white/40"
                  >
                    ✕
                  </button>
                </div>
              ))}
              {on && (
                <button
                  type="button"
                  onClick={() => {
                    const last = days[d][days[d].length - 1];
                    const start = last ? Math.min(timeToMinutes(last.end_time) + 60, 21 * 60) : 8 * 60;
                    update(d, [...days[d], { start_time: minutesToTime(start), end_time: minutesToTime(Math.min(start + 240, 22 * 60)) }]);
                  }}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400"
                >
                  + Add hours
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="md"
          onClick={() => {
            setMessage(null);
            setDays((prev) => {
              const next = { ...prev };
              for (let d = 0; d < 7; d++) if (d !== 1 && prev[d].length > 0) next[d] = prev[1].map((r) => ({ ...r }));
              return next;
            });
          }}
        >
          Copy Monday to working days
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={isSaving}
          className="flex-1"
          onClick={() =>
            startSaving(async () => {
              const flat = Object.entries(days).flatMap(([d, ranges]) => ranges.map((r) => ({ weekday: Number(d), ...r })));
              const r = await saveWeeklyHours(technicianId, flat);
              setMessage(r.ok ? { ok: true, text: "Hours saved." } : { ok: false, text: r.error });
              if (r.ok) router.refresh();
            })
          }
        >
          {isSaving ? "Saving…" : "Save hours"}
        </Button>
      </div>
      {message && <p className={cn("text-sm", message.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400")}>{message.text}</p>}
    </div>
  );
}

function describeBlock(b: AvailabilityData["blocks"][number]): string {
  const time = b.start_time && b.end_time ? `${formatTimeOnly(b.start_time)}–${formatTimeOnly(b.end_time)}` : "All day";
  if (b.repeat_weekly) {
    return `Every ${DAYS[weekday(b.start_date)]} · ${time}${b.end_date ? ` until ${formatDateOnly(b.end_date)}` : ""}`;
  }
  const dates = b.end_date && b.end_date !== b.start_date ? `${formatDateOnly(b.start_date)} – ${formatDateOnly(b.end_date)}` : formatDateOnly(b.start_date);
  return `${dates} · ${time}`;
}

function TimeOff({ technicianId, data, today }: { technicianId: string; data: AvailabilityData; today: string }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const blocks = [...data.blocks].sort((a, b) => a.start_date.localeCompare(b.start_date));

  return (
    <div className="space-y-3">
      <Button type="button" size="lg" onClick={() => setAdding(true)} className="w-full">
        + Block time
      </Button>
      {blocks.length === 0 && <p className="text-sm text-black/50 dark:text-white/50">No time off coming up.</p>}
      <ul className="space-y-2">
        {blocks.map((b) => (
          <li key={b.id} className="flex items-center justify-between gap-2 rounded-xl border border-black/10 p-3 dark:border-white/10">
            <div className="min-w-0">
              <p className="text-sm font-medium">{describeBlock(b)}</p>
              {b.reason && <p className="text-xs text-black/60 dark:text-white/60">{b.reason}</p>}
            </div>
            <button
              type="button"
              aria-label="Remove block"
              disabled={isPending}
              onClick={() =>
                startTransition(async () => {
                  const r = await deleteBlock(technicianId, b.id!);
                  if (!r.ok) setError(r.error);
                  else router.refresh();
                })
              }
              className="rounded-full px-2.5 py-1 text-black/50 hover:bg-black/5 dark:text-white/50 dark:hover:bg-white/10"
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      {adding && (
        <BlockSheet
          technicianId={technicianId}
          defaultDate={addDays(today, 1)}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

export function BlockSheet({
  technicianId,
  defaultDate,
  defaultStart,
  onClose,
  onSaved,
}: {
  technicianId: string;
  defaultDate: string;
  defaultStart?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [allDay, setAllDay] = useState(!defaultStart);
  const [from, setFrom] = useState(defaultDate);
  const [to, setTo] = useState(defaultDate);
  const [start, setStart] = useState(defaultStart ?? "12:00");
  const [end, setEnd] = useState(defaultStart ? minutesToTime(Math.min(timeToMinutes(defaultStart) + 60, 23 * 60)) : "13:00");
  const [reason, setReason] = useState("");
  const [repeat, setRepeat] = useState(false);
  const [conflicts, setConflicts] = useState<{ id: string; start: string; name: string | null }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function save(confirm = false) {
    setError(null);
    const input: BlockInput = {
      start_date: from,
      end_date: repeat ? null : to < from ? from : to,
      start_time: allDay ? null : start,
      end_time: allDay ? null : end,
      repeat_weekly: repeat,
      reason,
    };
    startTransition(async () => {
      const r = await addBlock(technicianId, input, confirm);
      if (r.ok) onSaved();
      else {
        setError(r.error);
        if (r.conflicts) setConflicts(r.conflicts);
      }
    });
  }

  return (
    <Sheet title="Block time" onClose={onClose} z={80}>
      <div className="space-y-3">
        <div className="inline-flex rounded-full border border-black/15 p-0.5 dark:border-white/20">
          {[true, false].map((v) => (
            <button
              key={String(v)}
              type="button"
              onClick={() => setAllDay(v)}
              className={cn("rounded-full px-4 py-1.5 text-sm font-medium", allDay === v ? "bg-black text-white dark:bg-white dark:text-black" : "")}
            >
              {v ? "All day" : "Hours"}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="w-12 text-black/60 dark:text-white/60">{repeat ? "Starts" : "From"}</span>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="flex-1" />
        </label>
        {!repeat && (
          <label className="flex items-center gap-2 text-sm">
            <span className="w-12 text-black/60 dark:text-white/60">To</span>
            <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="flex-1" />
          </label>
        )}
        {!allDay && (
          <div className="flex items-center gap-2 text-sm">
            <span className="w-12 text-black/60 dark:text-white/60">Time</span>
            <TimeSelect value={start} onChange={setStart} className="flex-1" />
            <span>–</span>
            <TimeSelect value={end} onChange={setEnd} className="flex-1" />
          </div>
        )}
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional, only you and admins see it)" className="w-full" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} className="h-4 w-4" />
          Repeat every {DAYS[weekday(from)]}
        </label>

        {conflicts && (
          <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            {conflicts.map((c) => (
              <p key={c.id} className="text-xs text-amber-900 dark:text-amber-200">
                {formatDay(c.start)} {formatTime(c.start)} · {c.name ?? "Survey"}
              </p>
            ))}
          </div>
        )}
        {error && <p className={cn("text-sm", conflicts ? "text-amber-800 dark:text-amber-300" : "text-red-600 dark:text-red-400")}>{error}</p>}

        <div className="flex gap-2">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} className="flex-1">
            Cancel
          </Button>
          <Button type="button" size="lg" disabled={isPending} onClick={() => save(!!conflicts)} className="flex-1">
            {isPending ? "Saving…" : conflicts ? "Block anyway" : "Block"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

// ── mode 2 ─────────────────────────────────────────────────────────────

// Hourly toggles, 6 AM – 8 PM, in slot-length steps.
function dayTimes(slotMinutes: number): string[] {
  const out: string[] = [];
  for (let m = 6 * 60; m + slotMinutes <= 21 * 60; m += slotMinutes) out.push(minutesToTime(m));
  return out;
}

function DateStrip({ today, value, onChange, badge }: { today: string; value: string; onChange: (d: string) => void; badge: (d: string) => number }) {
  const days = Array.from({ length: 35 }, (_, i) => addDays(today, i));
  return (
    <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {days.map((d) => {
        const [dow, md] = formatDateOnly(d).split(", ");
        const n = badge(d);
        return (
          <button
            key={d}
            type="button"
            onClick={() => onChange(d)}
            className={cn(
              "flex min-w-[3.4rem] shrink-0 flex-col items-center rounded-xl border px-2 py-2 text-xs",
              d === value ? "border-blue-600 bg-blue-600 text-white" : "border-black/15 dark:border-white/20"
            )}
          >
            <span className="font-medium">{dow}</span>
            <span className="text-sm font-semibold">{md?.split(" ")[1]}</span>
            <span className="text-[10px]">{n ? `${n} open` : "—"}</span>
          </button>
        );
      })}
    </div>
  );
}

function OpenSlotsMode({ technicianId, data, today, slotMinutes }: { technicianId: string; data: AvailabilityData; today: string; slotMinutes: number }) {
  const router = useRouter();
  const [date, setDate] = useState(addDays(today, 1));
  const [error, setError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyTo, setCopyTo] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();

  const openByDate = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const o of data.openSlots) {
      const d = new Date(o.starts_at);
      const key = laDate(d);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(laTime(d));
    }
    return map;
  }, [data.openSlots]);
  const open = openByDate.get(date) ?? new Set<string>();

  function save(times: string[]) {
    setError(null);
    startTransition(async () => {
      const r = await setOpenSlots(technicianId, date, times);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-black/60 dark:text-white/60">Tap a day, then tap the times you can do. Only open times can be booked.</p>
      <DateStrip today={today} value={date} onChange={setDate} badge={(d) => openByDate.get(d)?.size ?? 0} />
      <p className="text-sm font-medium">{formatDateOnly(date)}</p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {dayTimes(slotMinutes).map((t) => {
          const on = open.has(t);
          return (
            <button
              key={t}
              type="button"
              disabled={isPending}
              onClick={() => save(on ? [...open].filter((x) => x !== t) : [...open, t])}
              className={cn(
                "rounded-xl border px-2 py-3 text-sm font-medium",
                on ? "border-green-600 bg-green-600 text-white" : "border-black/15 dark:border-white/20"
              )}
            >
              {formatTimeOnly(t)}
            </button>
          );
        })}
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" size="md" disabled={open.size === 0} onClick={() => setCopying(true)}>
          Copy this day to…
        </Button>
        <Button type="button" variant="secondary" size="md" disabled={open.size === 0 || isPending} onClick={() => save([])}>
          Clear day
        </Button>
      </div>
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      {copying && (
        <Sheet title={`Copy ${formatDateOnly(date)} to…`} onClose={() => setCopying(false)} z={80}>
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {Array.from({ length: 35 }, (_, i) => addDays(today, i))
                .filter((d) => d !== date)
                .map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() =>
                      setCopyTo((prev) => {
                        const next = new Set(prev);
                        if (next.has(d)) next.delete(d);
                        else next.add(d);
                        return next;
                      })
                    }
                    className={cn("rounded-lg border px-2 py-2 text-xs", copyTo.has(d) ? "border-blue-600 bg-blue-600 text-white" : "border-black/15 dark:border-white/20")}
                  >
                    {formatDateOnly(d)}
                  </button>
                ))}
            </div>
            <Button
              type="button"
              size="lg"
              disabled={copyTo.size === 0 || isPending}
              className="w-full"
              onClick={() =>
                startTransition(async () => {
                  const r = await copyOpenSlots(technicianId, [...open], [...copyTo]);
                  if (!r.ok) setError(r.error);
                  else {
                    setCopying(false);
                    setCopyTo(new Set());
                    router.refresh();
                  }
                })
              }
            >
              {isPending ? "Copying…" : `Copy to ${copyTo.size} day${copyTo.size === 1 ? "" : "s"}`}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

// ── mode 3 ─────────────────────────────────────────────────────────────

function TemplateMode({ technicianId, data, today, slotMinutes }: { technicianId: string; data: AvailabilityData; today: string; slotMinutes: number }) {
  const [tab, setTab] = useState<"template" | "dates">("template");
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-full border border-black/15 p-0.5 dark:border-white/20">
        {(["template", "dates"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={cn("rounded-full px-4 py-1.5 text-sm font-medium", tab === t ? "bg-black text-white dark:bg-white dark:text-black" : "")}
          >
            {t === "template" ? "Standard times" : "Specific dates"}
          </button>
        ))}
      </div>
      {tab === "template" ? (
        <TemplateEditor technicianId={technicianId} templates={data.templates} />
      ) : (
        <DateOverrides technicianId={technicianId} data={data} today={today} slotMinutes={slotMinutes} />
      )}
    </div>
  );
}

function TemplateEditor({ technicianId, templates }: { technicianId: string; templates: AvailabilityData["templates"] }) {
  const router = useRouter();
  const [byDay, setByDay] = useState(() => {
    const m: Record<number, string[]> = {};
    for (let d = 0; d < 7; d++) m[d] = templates.filter((t) => t.weekday === d).map((t) => t.start_time).sort();
    return m;
  });
  const [adding, setAdding] = useState<Record<number, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <div className="space-y-3">
      <p className="text-sm text-black/60 dark:text-white/60">Standard survey start times for each weekday.</p>
      <ul className="divide-y divide-black/10 rounded-xl border border-black/10 dark:divide-white/10 dark:border-white/10">
        {ORDER.map((d) => (
          <li key={d} className="space-y-2 p-3">
            <p className="font-medium">{DAYS[d]}</p>
            <div className="flex flex-wrap gap-1.5">
              {byDay[d].length === 0 && <span className="text-xs text-black/50 dark:text-white/50">No times</span>}
              {byDay[d].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setByDay((p) => ({ ...p, [d]: p[d].filter((x) => x !== t) }))}
                  className="rounded-full bg-blue-600/10 px-3 py-1 text-sm font-medium text-blue-700 dark:text-blue-300"
                  title="Remove"
                >
                  {formatTimeOnly(t)} ✕
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <TimeSelect value={adding[d] ?? "08:00"} onChange={(v) => setAdding((p) => ({ ...p, [d]: v }))} className="flex-1" />
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={() => {
                  const t = adding[d] ?? "08:00";
                  setByDay((p) => ({ ...p, [d]: [...new Set([...p[d], t])].sort() }));
                }}
              >
                Add
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        size="lg"
        disabled={isPending}
        className="w-full"
        onClick={() =>
          startTransition(async () => {
            const slots = Object.entries(byDay).flatMap(([d, times]) => times.map((t) => ({ weekday: Number(d), start_time: t })));
            const r = await saveTemplate(technicianId, slots);
            setMessage(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: r.error });
            if (r.ok) router.refresh();
          })
        }
      >
        {isPending ? "Saving…" : "Save standard times"}
      </Button>
      {message && <p className={cn("text-sm", message.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400")}>{message.text}</p>}
    </div>
  );
}

function DateOverrides({ technicianId, data, today, slotMinutes }: { technicianId: string; data: AvailabilityData; today: string; slotMinutes: number }) {
  const router = useRouter();
  const [date, setDate] = useState(addDays(today, 1));
  const [extra, setExtra] = useState("08:00");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const dayOff = data.overrides.some((o) => o.date === date && o.start_time === null && !o.is_open);
  const templateTimes = data.templates.filter((t) => t.weekday === weekday(date)).map((t) => t.start_time);
  const active = new Set(candidateStarts("template", slotMinutes, data, date));
  const extras = data.overrides.filter((o) => o.date === date && o.start_time && o.is_open && !templateTimes.includes(o.start_time)).map((o) => o.start_time!);
  const shown = [...new Set([...templateTimes, ...extras])].sort();

  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    startTransition(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      else router.refresh();
    });

  return (
    <div className="space-y-3">
      <DateStrip today={today} value={date} onChange={setDate} badge={(d) => candidateStarts("template", slotMinutes, data, d).length} />
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{formatDateOnly(date)}</p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={dayOff}
            disabled={isPending}
            onChange={(e) => act(() => setSlotOverride(technicianId, date, null, e.target.checked ? false : null))}
          />
          Turn off whole day
        </label>
      </div>
      {!dayOff && (
        <>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {shown.length === 0 && <p className="col-span-3 text-sm text-black/50 dark:text-white/50">No standard times this weekday.</p>}
            {shown.map((t) => {
              const on = active.has(t);
              const isTemplate = templateTimes.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    act(() =>
                      setSlotOverride(technicianId, date, t, isTemplate ? (on ? false : null) : on ? null : true)
                    )
                  }
                  className={cn("rounded-xl border px-2 py-3 text-sm font-medium", on ? "border-green-600 bg-green-600 text-white" : "border-black/15 text-black/40 line-through dark:border-white/20 dark:text-white/40")}
                >
                  {formatTimeOnly(t)}
                </button>
              );
            })}
          </div>
          <div className="flex gap-2">
            <TimeSelect value={extra} onChange={setExtra} className="flex-1" />
            <Button type="button" variant="secondary" size="md" disabled={isPending} onClick={() => act(() => setSlotOverride(technicianId, date, extra, true))}>
              Add a time this day
            </Button>
          </div>
        </>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
