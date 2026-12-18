"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/components/ui/cn";
import {
  EMAIL_EVENT_LABEL,
  EMAIL_EVENTS,
  emailEnabled,
  MODE_LABEL,
  RECIPIENT_LABEL,
  RECIPIENT_TYPES,
  type AvailabilityMode,
  type SiteSurveySettings,
} from "@/lib/site-surveys/types";
import { saveSiteSurveySettings } from "./actions";

const MODE_HELP: Record<AvailabilityMode, string> = {
  weekly: "The tech sets weekly working hours, then blocks out days off, lunch, appointments.",
  open_slots: "The tech opens specific times on specific dates. Only those can be booked.",
  template: "Standard start times per weekday (e.g. 8, 10, 1, 3); the tech turns individual slots on or off by date.",
};

export function SettingsClient({ initial, isPreview }: { initial: SiteSurveySettings; isPreview: boolean }) {
  const [s, setS] = useState(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isSaving, startSaving] = useTransition();
  const set = <K extends keyof SiteSurveySettings>(k: K, v: SiteSurveySettings[K]) => {
    setMessage(null);
    setS((p) => ({ ...p, [k]: v }));
  };

  const num = (k: "slot_minutes" | "arrival_window_minutes" | "booking_horizon_days" | "min_lead_days", label: string, help: string, unit: string) => (
    <label className="block space-y-1">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex items-center gap-2">
        <Input type="number" inputMode="numeric" value={s[k]} onChange={(e) => set(k, Number(e.target.value))} className="w-28" />
        <span className="text-sm text-black/60 dark:text-white/60">{unit}</span>
      </div>
      <span className="block text-xs text-black/50 dark:text-white/50">{help}</span>
    </label>
  );

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">Site Survey Settings</h1>
        <p className="text-sm text-black/60 dark:text-white/60">Changes apply to new bookings. Surveys already booked never move.</p>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Availability mode</h2>
        {(Object.keys(MODE_LABEL) as AvailabilityMode[]).map((m) => (
          <label
            key={m}
            className={cn(
              "flex cursor-pointer gap-3 rounded-xl border p-3",
              s.availability_mode === m ? "border-blue-600 bg-blue-600/5" : "border-black/10 dark:border-white/10"
            )}
          >
            <input type="radio" name="mode" checked={s.availability_mode === m} onChange={() => set("availability_mode", m)} className="mt-1" />
            <span>
              <span className="block text-sm font-medium">{MODE_LABEL[m]}</span>
              <span className="block text-xs text-black/60 dark:text-white/60">{MODE_HELP[m]}</span>
            </span>
          </label>
        ))}
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        {num("slot_minutes", "Slot length", "How long each booking holds on the tech's calendar.", "minutes")}
        {num("arrival_window_minutes", "Arrival window", "What the customer is told (9:00 slot → 9:00–11:00).", "minutes")}
        {num("booking_horizon_days", "Book up to", "How far ahead reps and admins can book.", "days ahead")}
        {num("min_lead_days", "Earliest bookable day", "For reps and admins. 1 = tomorrow; same-day is never allowed. The tech can book any time.", "days from today")}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Emails</h2>
        <div className="overflow-x-auto rounded-xl border border-black/10 dark:border-white/10">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-black/10 text-xs text-black/60 dark:border-white/10 dark:text-white/60">
                <th className="p-2 text-left font-medium">Event</th>
                {RECIPIENT_TYPES.map((r) => (
                  <th key={r} className="p-2 font-medium">
                    {RECIPIENT_LABEL[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {EMAIL_EVENTS.map((e) => (
                <tr key={e} className="border-b border-black/5 last:border-0 dark:border-white/5">
                  <td className="p-2">{EMAIL_EVENT_LABEL[e]}</td>
                  {RECIPIENT_TYPES.map((r) => (
                    <td key={r} className="p-2 text-center">
                      <input
                        type="checkbox"
                        className="h-5 w-5"
                        checked={emailEnabled(s.email_toggles, e, r)}
                        onChange={(ev) =>
                          set("email_toggles", { ...s.email_toggles, [e]: { ...(s.email_toggles[e] ?? {}), [r]: ev.target.checked } })
                        }
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-black/50 dark:text-white/50">Customer emails never include internal notes.</p>
      </section>

      <section className="space-y-1">
        <h2 className="text-sm font-semibold">Test inbox (preview links only)</h2>
        <p className="text-xs text-black/60 dark:text-white/60">
          On a preview link, every survey email goes here instead of to the customer, rep or tech. The live site ignores this and emails the
          real people.{isPreview ? " You're on a preview link now." : ""}
        </p>
        <Input type="email" value={s.preview_test_email ?? ""} onChange={(e) => set("preview_test_email", e.target.value)} placeholder="you@example.com" className="w-full" />
      </section>

      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="lg"
          disabled={isSaving}
          onClick={() =>
            startSaving(async () => {
              const r = await saveSiteSurveySettings(s);
              setMessage(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: r.error });
            })
          }
        >
          {isSaving ? "Saving…" : "Save settings"}
        </Button>
        {message && <span className={cn("text-sm", message.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400")}>{message.text}</span>}
      </div>
    </div>
  );
}
