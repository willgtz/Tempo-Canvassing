import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { UserSession } from "@/lib/auth/session";
import { computeOpenSlots, fitsAvailability, type AvailabilityData, type BusyRange } from "./availability";
import { addDays, laDate, laToUtc } from "./time";
import {
  ACTIVE_STATUSES,
  type SiteSurvey,
  type SiteSurveySettings,
  type Slot,
  type SurveyViewerKind,
} from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export function viewerKind(session: UserSession): SurveyViewerKind {
  if (session.role === "site_survey_tech") return "tech";
  if (session.role === "admin" || session.role === "super_admin") return "admin";
  return "rep";
}

export const DEFAULT_SETTINGS: SiteSurveySettings = {
  availability_mode: "weekly",
  slot_minutes: 60,
  arrival_window_minutes: 120,
  booking_horizon_days: 30,
  min_lead_days: 1,
  email_toggles: {},
  preview_test_email: null,
};

export async function loadSettings(admin: Db): Promise<SiteSurveySettings> {
  const { data } = await admin
    .from("site_survey_settings")
    .select("availability_mode, slot_minutes, arrival_window_minutes, booking_horizon_days, min_lead_days, email_toggles, preview_test_email")
    .eq("id", true)
    .maybeSingle();
  return { ...DEFAULT_SETTINGS, ...(data ?? {}) } as SiteSurveySettings;
}

// One tech for now; the first active one.
export async function getTechnician(admin: Db): Promise<{ id: string; full_name: string; email: string | null } | null> {
  const { data } = await admin
    .from("profiles")
    .select("id, full_name, email")
    .eq("role", "site_survey_tech")
    .eq("active", true)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

export async function loadAvailabilityData(admin: Db, technicianId: string): Promise<AvailabilityData> {
  const [rules, blocks, openSlots, templates, overrides] = await Promise.all([
    admin.from("technician_availability_rules").select("weekday, start_time, end_time").eq("technician_id", technicianId),
    admin
      .from("technician_availability_blocks")
      .select("id, start_date, end_date, start_time, end_time, repeat_weekly, reason")
      .eq("technician_id", technicianId),
    admin
      .from("technician_open_slots")
      .select("starts_at")
      .eq("technician_id", technicianId)
      .gte("starts_at", new Date(Date.now() - 86400000 * 31).toISOString()),
    admin.from("technician_slot_templates").select("weekday, start_time").eq("technician_id", technicianId),
    admin
      .from("technician_slot_overrides")
      .select("date, start_time, is_open")
      .eq("technician_id", technicianId)
      .gte("date", addDays(laDate(new Date()), -31)),
  ]);
  const time = (t: string | null) => (t ? t.slice(0, 5) : t);
  return {
    rules: (rules.data ?? []).map((r) => ({ ...r, start_time: time(r.start_time)!, end_time: time(r.end_time)! })),
    blocks: (blocks.data ?? []).map((b) => ({ ...b, start_time: time(b.start_time), end_time: time(b.end_time) })),
    openSlots: openSlots.data ?? [],
    templates: (templates.data ?? []).map((t) => ({ ...t, start_time: time(t.start_time)! })),
    overrides: (overrides.data ?? []).map((o) => ({ ...o, start_time: time(o.start_time) })),
  };
}

export async function loadBusy(admin: Db, technicianId: string, fromIso: string, toIso: string, excludeId?: string): Promise<BusyRange[]> {
  let q = admin
    .from("site_surveys")
    .select("id, scheduled_start, scheduled_end")
    .eq("technician_id", technicianId)
    .in("status", ACTIVE_STATUSES)
    .lt("scheduled_start", toIso)
    .gt("scheduled_end", fromIso);
  if (excludeId) q = q.neq("id", excludeId);
  const { data } = await q;
  return (data ?? []).map((s) => ({ id: s.id, start: s.scheduled_start, end: s.scheduled_end }));
}

// First bookable day for reps and admins (never today).
export function earliestBookableDate(settings: SiteSurveySettings, now = new Date()): string {
  return addDays(laDate(now), Math.max(1, settings.min_lead_days));
}

export function lastBookableDate(settings: SiteSurveySettings, now = new Date()): string {
  return addDays(laDate(now), settings.booking_horizon_days);
}

// Open slots for reps/admins, honoring the same-day rule and the horizon.
export async function openSlots(
  admin: Db,
  settings: SiteSurveySettings,
  technicianId: string,
  fromDate: string,
  toDate: string,
  excludeSurveyId?: string
): Promise<Slot[]> {
  const first = earliestBookableDate(settings);
  const last = lastBookableDate(settings);
  const from = fromDate < first ? first : fromDate;
  const to = toDate > last ? last : toDate;
  if (from > to) return [];
  const data = await loadAvailabilityData(admin, technicianId);
  const busy = await loadBusy(
    admin,
    technicianId,
    laToUtc(from, "00:00").toISOString(),
    laToUtc(addDays(to, 1), "00:00").toISOString(),
    excludeSurveyId
  );
  return computeOpenSlots({
    mode: settings.availability_mode,
    slotMinutes: settings.slot_minutes,
    data,
    busy,
    fromDate: from,
    toDate: to,
    earliest: laToUtc(first, "00:00"),
  });
}

export function isConflict(
  survey: Pick<SiteSurvey, "status" | "scheduled_start" | "scheduled_end" | "booked_outside_availability">,
  settings: SiteSurveySettings,
  data: AvailabilityData
): boolean {
  if (!ACTIVE_STATUSES.includes(survey.status) || survey.booked_outside_availability) return false;
  if (new Date(survey.scheduled_end).getTime() < Date.now()) return false;
  return !fitsAvailability(settings.availability_mode, settings.slot_minutes, data, survey.scheduled_start, survey.scheduled_end);
}

// The newest signed HIC on an appointment (skipping ones replaced by a
// correction), which supplies the customer email and install address.
export async function signedHic(admin: Db, appointmentId: string) {
  const { data } = await admin
    .from("hics")
    .select(
      "id, customer_name, customer_phone, customer_email, install_address_line, install_city, install_state, install_zip, completed_at, corrected_into_hic_id"
    )
    .eq("appointment_id", appointmentId)
    .eq("status", "signed")
    .is("archived_at", null)
    .order("completed_at", { ascending: false, nullsFirst: false });
  const rows = data ?? [];
  return rows.find((h) => !h.corrected_into_hic_id) ?? rows[0] ?? null;
}

export async function closersOf(admin: Db, appointmentId: string) {
  const { data } = await admin
    .from("appointment_assignments")
    .select("user_id, profile:profiles!user_id(full_name, email)")
    .eq("appointment_id", appointmentId)
    .eq("role", "closer");
  return ((data ?? []) as unknown as { user_id: string; profile: { full_name: string; email: string | null } | null }[]).map(
    (r) => ({ id: r.user_id, full_name: r.profile?.full_name ?? "", email: r.profile?.email ?? null })
  );
}

export async function logEvent(admin: Db, surveyId: string, actorId: string | null, eventType: string, details: Record<string, unknown> = {}) {
  await admin.from("site_survey_events").insert({ survey_id: surveyId, actor_id: actorId, event_type: eventType, details });
}

export function arrivalWindow(startIso: string, settings: SiteSurveySettings) {
  const start = new Date(startIso);
  return {
    arrival_window_start: start.toISOString(),
    arrival_window_end: new Date(start.getTime() + settings.arrival_window_minutes * 60000).toISOString(),
  };
}
