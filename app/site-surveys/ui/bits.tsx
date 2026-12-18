"use client";

import { useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/components/ui/cn";
import { NEED_ACCESS_LABEL, STATUS_CHIP, STATUS_LABEL, type NeedAccessReason, type SurveyStatus } from "@/lib/site-surveys/types";

export function StatusChip({ status, reason, className }: { status: SurveyStatus; reason?: NeedAccessReason | null; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium", STATUS_CHIP[status], className)}>
      {STATUS_LABEL[status]}
      {status === "need_access" && reason ? ` · ${NEED_ACCESS_LABEL[reason]}` : ""}
    </span>
  );
}

export function EmailDot({ state }: { state: "sent" | "problem" | "none" }) {
  if (state === "none") return null;
  return (
    <span
      title={state === "sent" ? "Emails sent" : "An email wasn't sent"}
      className={cn("inline-flex items-center gap-0.5 text-[10px] font-medium", state === "sent" ? "text-green-700 dark:text-green-400" : "text-amber-700 dark:text-amber-400")}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-3 w-3">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3 7 9 6 9-6" />
      </svg>
      {state === "problem" ? "!" : ""}
    </span>
  );
}

// Calls onChange whenever site survey rows change (Supabase realtime,
// filtered by RLS), and when the app comes back to the foreground — so a
// rep's panel shows the tech's updates without a refresh.
export function useSurveyChanges(onChange: () => void, filter?: { appointmentId?: string; surveyId?: string }) {
  const cb = useRef(onChange);
  useEffect(() => {
    cb.current = onChange;
  });
  const appointmentId = filter?.appointmentId;
  const surveyId = filter?.surveyId;
  useEffect(() => {
    const supabase = createClient();
    const fire = () => cb.current();
    const channel = supabase.channel(`site-surveys-${appointmentId ?? surveyId ?? "all"}-${Math.random().toString(36).slice(2)}`);
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "site_surveys",
        ...(appointmentId ? { filter: `appointment_id=eq.${appointmentId}` } : surveyId ? { filter: `id=eq.${surveyId}` } : {}),
      },
      fire
    );
    if (surveyId) {
      channel.on("postgres_changes", { event: "*", schema: "public", table: "site_survey_notes", filter: `survey_id=eq.${surveyId}` }, fire);
      channel.on("postgres_changes", { event: "*", schema: "public", table: "site_survey_email_log", filter: `survey_id=eq.${surveyId}` }, fire);
    }
    channel.subscribe();
    const onVisible = () => document.visibilityState === "visible" && fire();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", fire);
    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", fire);
    };
  }, [appointmentId, surveyId]);
}

export function mapsUrl(address: string): string {
  return `https://maps.apple.com/?q=${encodeURIComponent(address)}`;
}

export function surveyAddress(s: { address_line: string | null; city: string | null; state: string | null; zip: string | null }): string {
  return [s.address_line, [s.city, s.state].filter(Boolean).join(", "), s.zip].filter(Boolean).join(" ").trim();
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
