"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { blockAppliesOn, type AvailabilityBlock, type AvailabilityData } from "@/lib/site-surveys/availability";
import { getTechnician, loadAvailabilityData, loadSettings, viewerKind } from "@/lib/site-surveys/server";
import { addDays, laDate, laTime, laToUtc, timeToMinutes } from "@/lib/site-surveys/time";
import { ACTIVE_STATUSES, type SiteSurveySettings } from "@/lib/site-surveys/types";

type Result = { ok: true } | { ok: false; error: string };

// The tech manages their own availability; admins manage any tech's.
async function authorize(technicianId: string) {
  const session = await getSession();
  if (!session) return null;
  const kind = viewerKind(session);
  if (kind === "admin" || (kind === "tech" && session.userId === technicianId)) {
    return { session, admin: createAdminClient() };
  }
  return null;
}

const TIME_RE = /^\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type AvailabilityPageData = {
  technician: { id: string; full_name: string } | null;
  settings: SiteSurveySettings;
  data: AvailabilityData;
  today: string;
};

export async function getAvailabilityPageData(): Promise<AvailabilityPageData | null> {
  const session = await getSession();
  if (!session) return null;
  const kind = viewerKind(session);
  if (kind === "rep") return null;
  const admin = createAdminClient();
  const settings = await loadSettings(admin);
  const tech =
    kind === "tech" ? { id: session.userId, full_name: session.fullName } : await getTechnician(admin);
  const today = laDate(new Date());
  if (!tech) return { technician: null, settings, data: { rules: [], blocks: [], openSlots: [], templates: [], overrides: [] }, today };
  const data = await loadAvailabilityData(admin, tech.id);
  // Only blocks that still matter.
  data.blocks = data.blocks.filter((b) => b.repeat_weekly ? !b.end_date || b.end_date >= today : (b.end_date ?? b.start_date) >= today);
  return { technician: { id: tech.id, full_name: tech.full_name }, settings, data, today };
}

// ── mode 1: weekly hours ──

export async function saveWeeklyHours(
  technicianId: string,
  rules: { weekday: number; start_time: string; end_time: string }[]
): Promise<Result> {
  const auth = await authorize(technicianId);
  if (!auth) return { ok: false, error: "Not allowed." };
  for (const r of rules) {
    if (!(r.weekday >= 0 && r.weekday <= 6) || !TIME_RE.test(r.start_time) || !TIME_RE.test(r.end_time)) {
      return { ok: false, error: "Some hours aren't valid." };
    }
    if (timeToMinutes(r.end_time) <= timeToMinutes(r.start_time)) return { ok: false, error: "Each end time must be after its start time." };
  }
  for (let d = 0; d < 7; d++) {
    const day = rules.filter((r) => r.weekday === d).sort((a, b) => a.start_time.localeCompare(b.start_time));
    for (let i = 1; i < day.length; i++) {
      if (day[i].start_time < day[i - 1].end_time) return { ok: false, error: "Hours on the same day can't overlap." };
    }
  }
  const { admin, session } = auth;
  const { error: delError } = await admin.from("technician_availability_rules").delete().eq("technician_id", technicianId);
  if (delError) return { ok: false, error: delError.message };
  if (rules.length) {
    const { error } = await admin.from("technician_availability_rules").insert(rules.map((r) => ({ ...r, technician_id: technicianId })));
    if (error) return { ok: false, error: error.message };
  }
  console.info("weekly hours saved", { technicianId, by: session.userId, count: rules.length });
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}

// ── mode 1: blocked time ──

export type BlockInput = {
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  repeat_weekly: boolean;
  reason: string;
};

export type AddBlockResult =
  | { ok: true }
  | { ok: false; error: string; conflicts?: { id: string; start: string; name: string | null }[] };

export async function addBlock(technicianId: string, input: BlockInput, confirmConflicts = false): Promise<AddBlockResult> {
  const auth = await authorize(technicianId);
  if (!auth) return { ok: false, error: "Not allowed." };
  if (!DATE_RE.test(input.start_date) || (input.end_date && !DATE_RE.test(input.end_date))) return { ok: false, error: "Pick valid dates." };
  if ((input.start_time === null) !== (input.end_time === null)) return { ok: false, error: "Pick both a start and an end time." };
  if (input.start_time && input.end_time && timeToMinutes(input.end_time) <= timeToMinutes(input.start_time)) {
    return { ok: false, error: "The end time must be after the start time." };
  }
  const endDate = input.repeat_weekly ? input.end_date : (input.end_date ?? input.start_date);
  if (endDate && endDate < input.start_date) return { ok: false, error: "The end date can't be before the start date." };
  const block: AvailabilityBlock = { ...input, end_date: endDate };

  // Surveys already booked in that time stay booked — warn first, then
  // they show as conflicts for the tech and admins.
  const { admin, session } = auth;
  const lastDate = endDate ?? addDays(input.start_date, 365);
  const { data: booked } = await admin
    .from("site_surveys")
    .select("id, scheduled_start, scheduled_end, customer_name")
    .eq("technician_id", technicianId)
    .in("status", ACTIVE_STATUSES)
    .gte("scheduled_start", laToUtc(input.start_date, "00:00").toISOString())
    .lt("scheduled_start", laToUtc(addDays(lastDate, 1), "00:00").toISOString());
  const conflicts = (booked ?? []).filter((s) => {
    const date = laDate(new Date(s.scheduled_start));
    if (!blockAppliesOn(block, date)) return false;
    if (!block.start_time || !block.end_time) return true;
    const start = laTime(new Date(s.scheduled_start));
    const end = laTime(new Date(s.scheduled_end));
    return start < block.end_time && end > block.start_time;
  });
  if (conflicts.length && !confirmConflicts) {
    return {
      ok: false,
      error: "You have surveys booked in that time. Block it anyway? They'll stay booked and be flagged to reschedule.",
      conflicts: conflicts.map((c) => ({ id: c.id, start: c.scheduled_start, name: c.customer_name })),
    };
  }

  const { error } = await admin.from("technician_availability_blocks").insert({
    technician_id: technicianId,
    start_date: block.start_date,
    end_date: block.end_date,
    start_time: block.start_time,
    end_time: block.end_time,
    repeat_weekly: block.repeat_weekly,
    reason: input.reason.trim() || null,
    created_by: session.userId,
  });
  if (error) return { ok: false, error: error.message };
  for (const c of conflicts) {
    await admin.from("site_survey_events").insert({
      survey_id: c.id,
      actor_id: session.userId,
      event_type: "conflict_flagged",
      details: { reason: "time blocked", block: input },
    });
  }
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}

export async function deleteBlock(technicianId: string, blockId: string): Promise<Result> {
  const auth = await authorize(technicianId);
  if (!auth) return { ok: false, error: "Not allowed." };
  const { error } = await auth.admin.from("technician_availability_blocks").delete().eq("id", blockId).eq("technician_id", technicianId);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}

// ── mode 2: open slots ──

export async function setOpenSlots(technicianId: string, date: string, times: string[]): Promise<Result> {
  const auth = await authorize(technicianId);
  if (!auth) return { ok: false, error: "Not allowed." };
  if (!DATE_RE.test(date) || times.some((t) => !TIME_RE.test(t))) return { ok: false, error: "Invalid time." };
  const { admin } = auth;
  const { error: delError } = await admin
    .from("technician_open_slots")
    .delete()
    .eq("technician_id", technicianId)
    .gte("starts_at", laToUtc(date, "00:00").toISOString())
    .lt("starts_at", laToUtc(addDays(date, 1), "00:00").toISOString());
  if (delError) return { ok: false, error: delError.message };
  if (times.length) {
    const { error } = await admin
      .from("technician_open_slots")
      .insert([...new Set(times)].map((t) => ({ technician_id: technicianId, starts_at: laToUtc(date, t).toISOString() })));
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}

export async function copyOpenSlots(technicianId: string, times: string[], toDates: string[]): Promise<Result> {
  for (const d of toDates) {
    const r = await setOpenSlots(technicianId, d, times);
    if (!r.ok) return r;
  }
  return { ok: true };
}

// ── mode 3: template ──

export async function saveTemplate(technicianId: string, slots: { weekday: number; start_time: string }[]): Promise<Result> {
  const auth = await authorize(technicianId);
  if (!auth) return { ok: false, error: "Not allowed." };
  if (slots.some((s) => !(s.weekday >= 0 && s.weekday <= 6) || !TIME_RE.test(s.start_time))) return { ok: false, error: "Invalid time." };
  const { admin } = auth;
  const { error: delError } = await admin.from("technician_slot_templates").delete().eq("technician_id", technicianId);
  if (delError) return { ok: false, error: delError.message };
  const unique = [...new Map(slots.map((s) => [`${s.weekday}-${s.start_time}`, s])).values()];
  if (unique.length) {
    const { error } = await admin.from("technician_slot_templates").insert(unique.map((s) => ({ ...s, technician_id: technicianId })));
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}

// is_open null removes the override (back to the template).
export async function setSlotOverride(technicianId: string, date: string, startTime: string | null, isOpen: boolean | null): Promise<Result> {
  const auth = await authorize(technicianId);
  if (!auth) return { ok: false, error: "Not allowed." };
  if (!DATE_RE.test(date) || (startTime && !TIME_RE.test(startTime))) return { ok: false, error: "Invalid time." };
  const { admin } = auth;
  let del = admin.from("technician_slot_overrides").delete().eq("technician_id", technicianId).eq("date", date);
  del = startTime ? del.eq("start_time", startTime) : del.is("start_time", null);
  const { error: delError } = await del;
  if (delError) return { ok: false, error: delError.message };
  if (isOpen !== null) {
    const { error } = await admin
      .from("technician_slot_overrides")
      .insert({ technician_id: technicianId, date, start_time: startTime, is_open: isOpen });
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/site-surveys", "layout");
  return { ok: true };
}
