"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatDay, formatRange } from "@/lib/site-surveys/time";
import { getAppointmentSurvey, type AppointmentSurveyState } from "../actions";
import { BookingFlow } from "./booking-flow";
import { StatusChip, useSurveyChanges } from "./bits";
import { Sheet } from "./sheet";
import { SurveyDetailSheet } from "./survey-detail";

// Sits right below Send HIC on both appointment panels. Closers see it
// (the button only once the HIC is signed); admins always.
export function SiteSurveySection({ appointmentId, hicKey }: { appointmentId: string; hicKey?: string }) {
  const [state, setState] = useState<AppointmentSurveyState | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [openSurveyId, setOpenSurveyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setState(await getAppointmentSurvey(appointmentId));
  }, [appointmentId]);

  // hicKey changes when the panel's HICs change (e.g. one gets signed).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on open / HIC change
    void refresh();
  }, [refresh, hicKey]);
  useSurveyChanges(() => void refresh(), { appointmentId });

  if (!state || state.hidden) return null;
  const survey = state.detail?.survey ?? null;

  return (
    <div className="mt-5 space-y-2 border-t border-black/10 pt-4 dark:border-white/10">
      <p className="text-sm font-medium">Site Survey</p>

      {survey ? (
        <button
          type="button"
          onClick={() => setOpenSurveyId(survey.id)}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-black/10 p-3 text-left active:bg-black/5 dark:border-white/10 dark:active:bg-white/5"
        >
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              <StatusChip status={survey.status} reason={survey.need_access_reason} />
              {state.detail?.conflict && <span className="text-[11px] font-medium text-red-600 dark:text-red-400">Conflict</span>}
            </span>
            <span className="mt-1 block text-sm">
              {formatDay(survey.arrival_window_start)} · arrival {formatRange(survey.arrival_window_start, survey.arrival_window_end)}
            </span>
            {state.detail?.notes[0]?.body && (
              <span className="mt-0.5 block truncate text-xs text-black/60 dark:text-white/60">Latest note: {state.detail.notes[0].body}</span>
            )}
          </span>
          <span className="shrink-0 text-black/40 dark:text-white/40">›</span>
        </button>
      ) : state.canSchedule ? (
        <Button type="button" size="lg" onClick={() => setScheduling(true)} className="w-full">
          Schedule Site Survey
        </Button>
      ) : (
        <p className="text-xs text-black/50 dark:text-white/50">{state.blockedReason}</p>
      )}

      {scheduling && (
        <Sheet title="Schedule Site Survey" onClose={() => setScheduling(false)}>
          <BookingFlow
            target={{ kind: "book", appointmentId, summary: { name: state.prefill.name, address: state.prefill.address, email: state.prefill.email } }}
            onDone={(id) => {
              setScheduling(false);
              void refresh();
              setOpenSurveyId(id);
            }}
          />
        </Sheet>
      )}
      {openSurveyId && <SurveyDetailSheet surveyId={openSurveyId} onClose={() => setOpenSurveyId(null)} onChanged={() => void refresh()} />}
    </div>
  );
}
