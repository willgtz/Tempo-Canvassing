"use server";

import { revalidatePath } from "next/cache";
import { getAdminSession } from "@/lib/auth/admin";
import { createAdminClient } from "@/lib/supabase/admin";
import { EMAIL_EVENTS, RECIPIENT_TYPES, type SiteSurveySettings } from "@/lib/site-surveys/types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Changing the mode or slot length never moves or deletes booked surveys;
// it only changes which new slots are offered.
export async function saveSiteSurveySettings(input: SiteSurveySettings): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await getAdminSession();
  if (!session) return { ok: false, error: "Only admins can change site survey settings." };
  if (!["weekly", "open_slots", "template"].includes(input.availability_mode)) return { ok: false, error: "Pick an availability mode." };
  const ints: [keyof SiteSurveySettings, number, number, string][] = [
    ["slot_minutes", 15, 240, "Slot length"],
    ["arrival_window_minutes", 15, 480, "Arrival window"],
    ["booking_horizon_days", 1, 365, "Booking horizon"],
    ["min_lead_days", 1, 30, "Earliest bookable day"],
  ];
  for (const [key, min, max, label] of ints) {
    const v = input[key] as number;
    if (!Number.isInteger(v) || v < min || v > max) return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  const previewEmail = input.preview_test_email?.trim() || null;
  if (previewEmail && !EMAIL_RE.test(previewEmail)) return { ok: false, error: "The test inbox email doesn't look right." };

  const toggles: Record<string, Record<string, boolean>> = {};
  for (const e of EMAIL_EVENTS) {
    toggles[e] = {};
    for (const r of RECIPIENT_TYPES) toggles[e][r] = input.email_toggles[e]?.[r] !== false;
  }

  const { error } = await createAdminClient()
    .from("site_survey_settings")
    .update({
      availability_mode: input.availability_mode,
      slot_minutes: input.slot_minutes,
      arrival_window_minutes: input.arrival_window_minutes,
      booking_horizon_days: input.booking_horizon_days,
      min_lead_days: input.min_lead_days,
      email_toggles: toggles,
      preview_test_email: previewEmail,
      updated_by: session.userId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", true);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}
