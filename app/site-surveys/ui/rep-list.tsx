"use client";

import { useCallback, useEffect, useState } from "react";
import { addDays, formatDay, formatRange, laToUtc } from "@/lib/site-surveys/time";
import { listSurveys, type SurveyListItem } from "../actions";
import { StatusChip, surveyAddress, useSurveyChanges } from "./bits";
import { SurveyDetailSheet } from "./survey-detail";

// A rep's own surveys (RLS only returns surveys on appointments they close).
export function RepSurveyList({ initialSurveyId, today }: { initialSurveyId: string | null; today: string }) {
  const [items, setItems] = useState<SurveyListItem[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(initialSurveyId);

  const load = useCallback(async () => {
    const res = await listSurveys({
      from: laToUtc(addDays(today, -90), "00:00").toISOString(),
      to: laToUtc(addDays(today, 180), "00:00").toISOString(),
    });
    setItems(res.items);
  }, [today]);

  useEffect(() => {
    void load();
  }, [load]);
  useSurveyChanges(() => void load());

  const now = Date.now();
  const upcoming = (items ?? []).filter((i) => new Date(i.survey.scheduled_end).getTime() >= now && i.survey.status !== "canceled");
  const past = (items ?? []).filter((i) => !upcoming.includes(i)).reverse();

  const section = (title: string, list: SurveyListItem[]) => (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold text-black/60 dark:text-white/60">{title}</h2>
      {list.length === 0 && <p className="text-sm text-black/50 dark:text-white/50">None.</p>}
      {list.map(({ survey: s }) => (
        <button
          key={s.id}
          type="button"
          onClick={() => setOpenId(s.id)}
          className="block w-full rounded-xl border border-black/10 p-3 text-left active:bg-black/5 dark:border-white/10 dark:active:bg-white/5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{s.customer_name ?? "Customer"}</span>
            <StatusChip status={s.status} reason={s.need_access_reason} />
          </div>
          <p className="mt-1 text-sm">
            {formatDay(s.arrival_window_start)} · arrival {formatRange(s.arrival_window_start, s.arrival_window_end)}
          </p>
          <p className="truncate text-xs text-black/60 dark:text-white/60">{surveyAddress(s)}</p>
        </button>
      ))}
    </section>
  );

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">My Site Surveys</h1>
        <p className="text-sm text-black/60 dark:text-white/60">
          Surveys on appointments you close. Schedule one from the appointment once its HIC is signed.
        </p>
      </div>
      {items === null ? (
        <p className="text-sm text-black/50 dark:text-white/50">Loading…</p>
      ) : (
        <>
          {section("Upcoming", upcoming)}
          {section("Past & canceled", past)}
        </>
      )}
      {openId && <SurveyDetailSheet surveyId={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} />}
    </div>
  );
}
