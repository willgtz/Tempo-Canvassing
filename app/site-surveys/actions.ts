"use server";

import { after } from "next/server";
import { getSession, type UserSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifySurveyEvent } from "@/lib/site-surveys/email";
import { blockAppliesOn, computeOpenSlots, fitsAvailability, type AvailabilityBlock } from "@/lib/site-surveys/availability";
import {
  arrivalWindow,
  closersOf,
  earliestBookableDate,
  getTechnician,
  isConflict,
  lastBookableDate,
  loadAvailabilityData,
  loadBusy,
  loadSettings,
  logEvent,
  openSlots,
  signedHic,
  viewerKind,
} from "@/lib/site-surveys/server";
import { addDays, laDate, laToUtc } from "@/lib/site-surveys/time";
import {
  ACTIVE_STATUSES,
  SURVEY_COLUMNS,
  SURVEY_STATUSES,
  type EmailEvent,
  type NeedAccessReason,
  type SiteSurvey,
  type Slot,
  type SurveyDetail,
  type SurveyStatus,
  type SurveyViewerKind,
} from "@/lib/site-surveys/types";

const PHOTO_BUCKET = "site-survey-photos";
const RESCHEDULABLE: SurveyStatus[] = ["scheduled", "rescheduled", "not_home", "unable_to_reach", "need_access"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Ctx = {
  session: UserSession;
  kind: SurveyViewerKind;
  supabase: Awaited<ReturnType<typeof createClient>>;
  admin: ReturnType<typeof createAdminClient>;
};

async function context(): Promise<Ctx | null> {
  const session = await getSession();
  if (!session) return null;
  return { session, kind: viewerKind(session), supabase: await createClient(), admin: createAdminClient() };
}

const canManage = (kind: SurveyViewerKind) => kind === "admin" || kind === "tech";

// The survey if this user can see it (RLS: admin/tech, or closer).
async function visibleSurvey(ctx: Ctx, surveyId: string): Promise<SiteSurvey | null> {
  const { data } = await ctx.supabase.from("site_surveys").select(SURVEY_COLUMNS).eq("id", surveyId).maybeSingle();
  return (data as SiteSurvey | null) ?? null;
}

function notify(surveyId: string, event: EmailEvent, actorId: string) {
  after(() => notifySurveyEvent(surveyId, event, { actorId }));
}

// ── appointment panel ──────────────────────────────────────────────────

export type AppointmentSurveyState =
  | { hidden: true }
  | {
      hidden: false;
      detail: SurveyDetail | null;
      canSchedule: boolean;
      blockedReason: string | null;
      viewer: SurveyViewerKind;
      prefill: { name: string | null; email: string | null; phone: string | null; address: string | null };
    };

export async function getAppointmentSurvey(appointmentId: string): Promise<AppointmentSurveyState> {
  const ctx = await context();
  if (!ctx) return { hidden: true };
  const { admin } = ctx;

  if (ctx.kind === "rep") {
    const { data: mine } = await admin
      .from("appointment_assignments")
      .select("id")
      .eq("appointment_id", appointmentId)
      .eq("user_id", ctx.session.userId)
      .eq("role", "closer")
      .maybeSingle();
    if (!mine) return { hidden: true };
  }

  const { data: existing } = await ctx.supabase
    .from("site_surveys")
    .select("id")
    .eq("appointment_id", appointmentId)
    .neq("status", "canceled")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const [hic, tech] = await Promise.all([signedHic(admin, appointmentId), getTechnician(admin)]);
  let blockedReason: string | null = null;
  if (!tech) blockedReason = "No site survey technician is set up yet.";
  else if (ctx.kind === "rep" && !hic) blockedReason = "Available once the HIC is signed.";

  const prefill = hic
    ? {
        name: hic.customer_name,
        email: hic.customer_email,
        phone: hic.customer_phone,
        address: [hic.install_address_line, hic.install_city, hic.install_state, hic.install_zip].filter(Boolean).join(", "),
      }
    : await leadPrefill(admin, appointmentId);

  return {
    hidden: false,
    detail: existing ? await buildDetail(ctx, existing.id) : null,
    canSchedule: !existing && !blockedReason,
    blockedReason: existing ? null : blockedReason,
    viewer: ctx.kind,
    prefill,
  };
}

async function leadPrefill(admin: Ctx["admin"], appointmentId: string) {
  const { data } = await admin
    .from("appointments")
    .select("lead:leads(first_name, last_name, phone, email, address_line, city, state, zipcode)")
    .eq("id", appointmentId)
    .maybeSingle();
  const lead = (data as unknown as { lead: Record<string, string | null> | null } | null)?.lead;
  if (!lead) return { name: null, email: null, phone: null, address: null };
  return {
    name: [lead.first_name, lead.last_name].filter(Boolean).join(" ") || null,
    email: lead.email,
    phone: lead.phone,
    address: [lead.address_line, lead.city, lead.state, lead.zipcode].filter(Boolean).join(", "),
  };
}

// ── detail ─────────────────────────────────────────────────────────────

async function buildDetail(ctx: Ctx, surveyId: string): Promise<SurveyDetail | null> {
  const survey = await visibleSurvey(ctx, surveyId);
  if (!survey) return null;
  const { admin } = ctx;
  const [notesRes, eventsRes, logRes, settings, availability, closers, techRes, apptRes] = await Promise.all([
    ctx.supabase
      .from("site_survey_notes")
      .select("id, author_id, body, attachments, created_at, author:profiles!author_id(full_name)")
      .eq("survey_id", surveyId)
      .order("created_at", { ascending: false }),
    ctx.supabase
      .from("site_survey_events")
      .select("id, event_type, details, created_at, actor:profiles!actor_id(full_name)")
      .eq("survey_id", surveyId)
      .order("created_at", { ascending: false }),
    ctx.supabase
      .from("site_survey_email_log")
      .select("id, event, recipient_type, recipient_email, status, reason, created_at")
      .eq("survey_id", surveyId)
      .order("created_at", { ascending: false }),
    loadSettings(admin),
    loadAvailabilityData(admin, survey.technician_id),
    survey.appointment_id ? closersOf(admin, survey.appointment_id) : Promise.resolve([]),
    admin.from("profiles").select("full_name").eq("id", survey.technician_id).maybeSingle(),
    survey.appointment_id
      ? admin.from("appointments").select("scheduled_at").eq("id", survey.appointment_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  type NoteRow = { id: string; author_id: string; body: string; attachments: string[]; created_at: string; author: { full_name: string } | null };
  const noteRows = (notesRes.data ?? []) as unknown as NoteRow[];
  const paths = noteRows.flatMap((n) => n.attachments ?? []);
  const urls = new Map<string, string | null>();
  if (paths.length) {
    const { data } = await admin.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600);
    for (const row of data ?? []) if (row.path) urls.set(row.path, row.signedUrl);
  }

  const busy = ACTIVE_STATUSES.includes(survey.status)
    ? await loadBusy(admin, survey.technician_id, survey.scheduled_start, survey.scheduled_end, survey.id)
    : [];

  const isOwnCloser = ctx.kind === "rep";
  const open = RESCHEDULABLE.includes(survey.status);
  type EventRow = { id: string; event_type: string; details: Record<string, unknown>; created_at: string; actor: { full_name: string } | null };

  return {
    survey,
    technicianName: techRes.data?.full_name ?? null,
    closerName: closers.map((c) => c.full_name).join(", ") || null,
    appointmentScheduledAt: (apptRes.data as { scheduled_at: string } | null)?.scheduled_at ?? null,
    notes: noteRows.map((n) => ({
      id: n.id,
      author_id: n.author_id,
      author_name: n.author?.full_name ?? "Unknown",
      body: n.body,
      photos: (n.attachments ?? []).map((p) => ({ path: p, url: urls.get(p) ?? null })),
      created_at: n.created_at,
    })),
    events: ((eventsRes.data ?? []) as unknown as EventRow[]).map((e) => ({
      id: e.id,
      actor_name: e.actor?.full_name ?? null,
      event_type: e.event_type,
      details: e.details,
      created_at: e.created_at,
    })),
    emailLog: (logRes.data ?? []) as SurveyDetail["emailLog"],
    conflict: isConflict(survey, settings, availability),
    overlaps: busy.length > 0,
    viewer: ctx.kind,
    canReschedule: open && (canManage(ctx.kind) || isOwnCloser),
    // Closers can reschedule their own survey but never cancel it.
    canCancel: open && canManage(ctx.kind),
    canManage: canManage(ctx.kind),
  };
}

export async function getSurveyDetail(surveyId: string): Promise<SurveyDetail | null> {
  const ctx = await context();
  if (!ctx) return null;
  return buildDetail(ctx, surveyId);
}

// ── slots ──────────────────────────────────────────────────────────────

export type BookingOptions = {
  ok: boolean;
  error?: string;
  slots: Slot[];
  earliestDate: string;
  lastDate: string;
  slotMinutes: number;
  arrivalMinutes: number;
  viewer: SurveyViewerKind;
};

// The one place booking screens get open slots from.
export async function getBookingOptions(fromDate: string, toDate: string, excludeSurveyId?: string): Promise<BookingOptions> {
  const ctx = await context();
  const empty = { slots: [], earliestDate: "", lastDate: "", slotMinutes: 60, arrivalMinutes: 120, viewer: "rep" as const };
  if (!ctx) return { ok: false, error: "Not signed in.", ...empty };
  const settings = await loadSettings(ctx.admin);
  const tech = await getTechnician(ctx.admin);
  const base = {
    earliestDate: earliestBookableDate(settings),
    lastDate: lastBookableDate(settings),
    slotMinutes: settings.slot_minutes,
    arrivalMinutes: settings.arrival_window_minutes,
    viewer: ctx.kind,
  };
  if (!tech) return { ok: false, error: "No site survey technician is set up yet.", slots: [], ...base };
  if (ctx.kind === "tech") {
    // The tech can book any time; slots are just suggestions, from today.
    const data = await loadAvailabilityData(ctx.admin, tech.id);
    const busy = await loadBusy(ctx.admin, tech.id, laToUtc(fromDate, "00:00").toISOString(), laToUtc(addDays(toDate, 1), "00:00").toISOString(), excludeSurveyId);
    const slots = computeOpenSlots({
      mode: settings.availability_mode,
      slotMinutes: settings.slot_minutes,
      data,
      busy,
      fromDate,
      toDate,
      earliest: new Date(),
    });
    return { ok: true, slots, ...base, earliestDate: laDate(new Date()) };
  }
  const slots = await openSlots(ctx.admin, settings, tech.id, fromDate, toDate, excludeSurveyId);
  return { ok: true, slots, ...base };
}

// ── booking ────────────────────────────────────────────────────────────

export type BookInput = {
  appointmentId?: string | null;
  unlinked?: { name: string; phone: string; email: string; addressLine: string; city: string; state: string; zip: string } | null;
  start: string;
  idempotencyKey: string;
  allowOutside?: boolean; // admin: outside availability (with warning)
  confirmOverlap?: boolean; // tech: over another survey
  customerEmail?: string | null; // admin/tech, when there's no HIC email
};

export type BookResult =
  | { ok: true; surveyId: string }
  | {
      ok: false;
      error: string;
      code?: "slot_taken" | "overlap" | "outside" | "exists";
      slots?: Slot[];
      overlaps?: { start: string; end: string; name: string | null }[];
    };

type TimeCheck =
  | { ok: true; start: Date; end: Date; outside: boolean; overlap: boolean }
  | Extract<BookResult, { ok: false }>;

async function checkTime(
  ctx: Ctx,
  techId: string,
  startIso: string,
  opts: { allowOutside?: boolean; confirmOverlap?: boolean; excludeSurveyId?: string }
): Promise<TimeCheck> {
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return { ok: false, error: "Pick a valid time." };
  const settings = await loadSettings(ctx.admin);
  const end = new Date(start.getTime() + settings.slot_minutes * 60000);
  const date = laDate(start);
  const data = await loadAvailabilityData(ctx.admin, techId);
  const outside = !fitsAvailability(settings.availability_mode, settings.slot_minutes, data, start.toISOString(), end.toISOString());
  const busy = await loadBusy(ctx.admin, techId, start.toISOString(), end.toISOString(), opts.excludeSurveyId);

  if (ctx.kind === "tech") {
    if (busy.length && !opts.confirmOverlap) {
      const { data: rows } = await ctx.admin
        .from("site_surveys")
        .select("scheduled_start, scheduled_end, customer_name")
        .in("id", busy.map((b) => b.id!));
      return {
        ok: false,
        code: "overlap",
        error: "This time overlaps another survey. Book it anyway?",
        overlaps: (rows ?? []).map((r) => ({ start: r.scheduled_start, end: r.scheduled_end, name: r.customer_name })),
      };
    }
    return { ok: true, start, end, outside, overlap: busy.length > 0 };
  }

  // Reps and admins: never same-day, never past the booking horizon.
  if (date < earliestBookableDate(settings)) {
    return { ok: false, error: "Surveys can't be booked for today. The earliest is tomorrow." };
  }
  if (date > lastBookableDate(settings)) {
    return { ok: false, error: `Surveys can only be booked up to ${settings.booking_horizon_days} days ahead.` };
  }
  const freshSlots = () => openSlots(ctx.admin, settings, techId, date, addDays(date, 6), opts.excludeSurveyId);
  if (busy.length) {
    return { ok: false, code: "slot_taken", error: "That slot was just taken. Pick another time.", slots: await freshSlots() };
  }
  if (outside) {
    if (ctx.kind === "admin" && opts.allowOutside) return { ok: true, start, end, outside: true, overlap: false };
    if (ctx.kind === "admin") return { ok: false, code: "outside", error: "That time is outside the tech's availability. Book it anyway?" };
    return { ok: false, code: "slot_taken", error: "That time isn't open anymore. Pick another time.", slots: await freshSlots() };
  }
  return { ok: true, start, end, outside: false, overlap: false };
}

function dbError(error: { code?: string; message: string }): Extract<BookResult, { ok: false }> {
  if (error.code === "23P01") return { ok: false, code: "slot_taken", error: "That slot was just taken. Pick another time." };
  if (error.code === "23505" && error.message.includes("one_per_appointment"))
    return { ok: false, code: "exists", error: "This appointment already has a site survey." };
  return { ok: false, error: error.message };
}

export async function bookSurvey(input: BookInput): Promise<BookResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Not signed in." };
  const { admin, session, kind } = ctx;

  if (input.idempotencyKey) {
    const { data: dup } = await admin.from("site_surveys").select("id").eq("idempotency_key", input.idempotencyKey).maybeSingle();
    if (dup) return { ok: true, surveyId: dup.id };
  }

  const tech = await getTechnician(admin);
  if (!tech) return { ok: false, error: "No site survey technician is set up yet. An admin can make someone a Site Survey Tech on the Reps page." };

  // Who the customer is, and whether this user may book for them.
  let customer: { name: string | null; phone: string | null; email: string | null; line: string | null; city: string | null; state: string | null; zip: string | null };
  if (input.appointmentId) {
    if (kind === "rep") {
      const { data: mine } = await admin
        .from("appointment_assignments")
        .select("id")
        .eq("appointment_id", input.appointmentId)
        .eq("user_id", session.userId)
        .eq("role", "closer")
        .maybeSingle();
      if (!mine) return { ok: false, error: "Only the closer on this appointment can schedule its site survey." };
    }
    const hic = await signedHic(admin, input.appointmentId);
    if (kind === "rep" && !hic) return { ok: false, error: "The site survey can be scheduled once the HIC is signed." };
    if (hic) {
      customer = {
        name: hic.customer_name,
        phone: hic.customer_phone,
        email: hic.customer_email,
        line: hic.install_address_line,
        city: hic.install_city,
        state: hic.install_state,
        zip: hic.install_zip,
      };
    } else {
      const { data } = await admin
        .from("appointments")
        .select("lead:leads(first_name, last_name, phone, email, address_line, city, state, zipcode)")
        .eq("id", input.appointmentId)
        .maybeSingle();
      const lead = (data as unknown as { lead: Record<string, string | null> | null } | null)?.lead;
      if (!lead) return { ok: false, error: "Appointment not found." };
      customer = {
        name: [lead.first_name, lead.last_name].filter(Boolean).join(" ") || null,
        phone: lead.phone,
        email: lead.email,
        line: lead.address_line,
        city: lead.city,
        state: lead.state,
        zip: lead.zipcode,
      };
    }
    if (canManage(kind) && input.customerEmail?.trim()) customer.email = input.customerEmail.trim();
  } else {
    if (!canManage(kind)) return { ok: false, error: "Pick an appointment to schedule a survey for." };
    const u = input.unlinked;
    if (!u?.name.trim() || !u.addressLine.trim()) return { ok: false, error: "Customer name and address are required." };
    if (u.email.trim() && !EMAIL_RE.test(u.email.trim())) return { ok: false, error: "That email doesn't look right." };
    customer = {
      name: u.name.trim(),
      phone: u.phone.trim() || null,
      email: u.email.trim() || null,
      line: u.addressLine.trim(),
      city: u.city.trim() || null,
      state: u.state.trim() || null,
      zip: u.zip.trim() || null,
    };
  }
  if (customer.email && !EMAIL_RE.test(customer.email)) customer.email = null;

  const time = await checkTime(ctx, tech.id, input.start, { allowOutside: input.allowOutside, confirmOverlap: input.confirmOverlap });
  if (!time.ok) return time;

  const settings = await loadSettings(admin);
  const techOverride = kind === "tech" && (time.outside || time.overlap);
  const { data: inserted, error } = await admin
    .from("site_surveys")
    .insert({
      appointment_id: input.appointmentId ?? null,
      technician_id: tech.id,
      scheduled_start: time.start.toISOString(),
      scheduled_end: time.end.toISOString(),
      ...arrivalWindow(time.start.toISOString(), settings),
      status: "scheduled",
      customer_name: customer.name,
      customer_phone: customer.phone,
      customer_email: customer.email,
      address_line: customer.line,
      city: customer.city,
      state: customer.state,
      zip: customer.zip,
      created_by: session.userId,
      created_via: kind,
      tech_override: techOverride,
      booked_outside_availability: time.outside,
      idempotency_key: input.idempotencyKey || null,
    })
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505" && error.message.includes("idempotency")) {
      const { data: dup } = await admin.from("site_surveys").select("id").eq("idempotency_key", input.idempotencyKey).maybeSingle();
      if (dup) return { ok: true, surveyId: dup.id };
    }
    const result = dbError(error);
    if (result.code === "slot_taken") {
      const date = laDate(time.start);
      result.slots = await openSlots(admin, settings, tech.id, date, addDays(date, 6));
    }
    return result;
  }

  await logEvent(admin, inserted.id, session.userId, "created", {
    start: time.start.toISOString(),
    via: kind,
    tech_override: techOverride,
    outside_availability: time.outside,
    linked: !!input.appointmentId,
  });
  notify(inserted.id, "scheduled", session.userId);
  return { ok: true, surveyId: inserted.id };
}

export async function rescheduleSurvey(input: {
  surveyId: string;
  start: string;
  allowOutside?: boolean;
  confirmOverlap?: boolean;
}): Promise<BookResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Not signed in." };
  const survey = await visibleSurvey(ctx, input.surveyId);
  if (!survey) return { ok: false, error: "Survey not found." };
  if (!RESCHEDULABLE.includes(survey.status)) return { ok: false, error: "This survey can't be rescheduled." };

  const time = await checkTime(ctx, survey.technician_id, input.start, {
    allowOutside: input.allowOutside,
    confirmOverlap: input.confirmOverlap,
    excludeSurveyId: survey.id,
  });
  if (!time.ok) return time;

  const settings = await loadSettings(ctx.admin);
  const techOverride = ctx.kind === "tech" && (time.outside || time.overlap);
  const { error } = await ctx.admin
    .from("site_surveys")
    .update({
      scheduled_start: time.start.toISOString(),
      scheduled_end: time.end.toISOString(),
      ...arrivalWindow(time.start.toISOString(), settings),
      status: "rescheduled",
      need_access_reason: null,
      tech_override: techOverride,
      booked_outside_availability: time.outside,
    })
    .eq("id", survey.id);
  if (error) return dbError(error);

  await logEvent(ctx.admin, survey.id, ctx.session.userId, "rescheduled", {
    from: survey.scheduled_start,
    to: time.start.toISOString(),
    previous_status: survey.status,
    tech_override: techOverride,
    outside_availability: time.outside,
  });
  notify(survey.id, "rescheduled", ctx.session.userId);
  return { ok: true, surveyId: survey.id };
}

export async function cancelSurvey(surveyId: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Not signed in." };
  if (!canManage(ctx.kind)) return { ok: false, error: "Only the tech or an admin can cancel a survey." };
  const survey = await visibleSurvey(ctx, surveyId);
  if (!survey) return { ok: false, error: "Survey not found." };
  if (!RESCHEDULABLE.includes(survey.status)) return { ok: false, error: "This survey can't be canceled." };
  const { error } = await ctx.admin.from("site_surveys").update({ status: "canceled", needs_review: null }).eq("id", surveyId);
  if (error) return { ok: false, error: error.message };
  if (reason.trim()) {
    await ctx.admin.from("site_survey_notes").insert({ survey_id: surveyId, author_id: ctx.session.userId, body: `Canceled: ${reason.trim()}` });
  }
  await logEvent(ctx.admin, surveyId, ctx.session.userId, "status_changed", { from: survey.status, to: "canceled", reason: reason.trim() || null });
  notify(surveyId, "canceled", ctx.session.userId);
  return { ok: true };
}

export async function setSurveyStatus(input: {
  surveyId: string;
  status: SurveyStatus;
  needAccessReason?: NeedAccessReason | null;
  note?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Only the tech or an admin can change a survey's status." };
  if (!SURVEY_STATUSES.includes(input.status)) return { ok: false, error: "Unknown status." };
  if (input.status === "need_access" && !input.needAccessReason) return { ok: false, error: "Pick what access is needed." };
  const survey = await visibleSurvey(ctx, input.surveyId);
  if (!survey) return { ok: false, error: "Survey not found." };

  const { error } = await ctx.admin
    .from("site_surveys")
    .update({
      status: input.status,
      need_access_reason: input.status === "need_access" ? input.needAccessReason : null,
    })
    .eq("id", survey.id);
  if (error) return dbError(error);

  if (input.note?.trim()) {
    await ctx.admin.from("site_survey_notes").insert({ survey_id: survey.id, author_id: ctx.session.userId, body: input.note.trim() });
  }
  await logEvent(ctx.admin, survey.id, ctx.session.userId, "status_changed", {
    from: survey.status,
    to: input.status,
    need_access_reason: input.status === "need_access" ? input.needAccessReason : null,
  });

  const event: EmailEvent | null =
    input.status === "completed"
      ? "completed"
      : input.status === "canceled"
        ? "canceled"
        : ["not_home", "unable_to_reach", "need_access"].includes(input.status)
          ? "disposition"
          : null;
  if (event) notify(survey.id, event, ctx.session.userId);
  return { ok: true };
}

// ── notes & photos ─────────────────────────────────────────────────────

// One photo per call (server action bodies are capped near 1 MB; the
// client shrinks photos first).
export async function uploadSurveyPhoto(formData: FormData): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Not allowed." };
  const surveyId = String(formData.get("surveyId") ?? "");
  const file = formData.get("photo");
  if (!(file instanceof File)) return { ok: false, error: "No photo." };
  if (!file.type.startsWith("image/")) return { ok: false, error: "Only photos can be attached." };
  if (!(await visibleSurvey(ctx, surveyId))) return { ok: false, error: "Survey not found." };
  const path = `${surveyId}/${crypto.randomUUID()}.jpg`;
  const { error } = await ctx.admin.storage
    .from(PHOTO_BUCKET)
    .upload(path, new Uint8Array(await file.arrayBuffer()), { contentType: file.type || "image/jpeg" });
  if (error) return { ok: false, error: error.message };
  return { ok: true, path };
}

export async function addSurveyNote(surveyId: string, body: string, photoPaths: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Only the tech or an admin can add notes." };
  if (!body.trim() && photoPaths.length === 0) return { ok: false, error: "Write a note or add a photo." };
  if (!(await visibleSurvey(ctx, surveyId))) return { ok: false, error: "Survey not found." };
  const paths = photoPaths.filter((p) => p.startsWith(`${surveyId}/`));
  const { error } = await ctx.admin
    .from("site_survey_notes")
    .insert({ survey_id: surveyId, author_id: ctx.session.userId, body: body.trim(), attachments: paths });
  if (error) return { ok: false, error: error.message };
  await logEvent(ctx.admin, surveyId, ctx.session.userId, "note_added", { photos: paths.length });
  return { ok: true };
}

export async function resendSurveyEmails(surveyId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Not allowed." };
  const survey = await visibleSurvey(ctx, surveyId);
  if (!survey) return { ok: false, error: "Survey not found." };
  const { data: last } = await ctx.admin
    .from("site_survey_email_log")
    .select("event")
    .eq("survey_id", surveyId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const event = (last?.event as EmailEvent | undefined) ?? "scheduled";
  await notifySurveyEvent(surveyId, event, { actorId: ctx.session.userId, ignoreToggles: true });
  await logEvent(ctx.admin, surveyId, ctx.session.userId, "emails_resent", { event });
  return { ok: true };
}

// ── calendar / lists ───────────────────────────────────────────────────

export type SurveyListItem = {
  survey: SiteSurvey;
  closerName: string | null;
  conflict: boolean;
  email: "sent" | "problem" | "none";
};

export async function listSurveys(input: {
  from: string; // ISO
  to: string; // ISO
  filter?: "all" | "unlinked" | "review";
}): Promise<{ items: SurveyListItem[]; blocks: AvailabilityBlock[]; viewer: SurveyViewerKind; technicianId: string | null; mode: string }> {
  const ctx = await context();
  if (!ctx) return { items: [], blocks: [], viewer: "rep", technicianId: null, mode: "weekly" };
  let q = ctx.supabase.from("site_surveys").select(SURVEY_COLUMNS).order("scheduled_start");
  if (input.filter === "unlinked" && canManage(ctx.kind)) q = q.is("appointment_id", null).neq("status", "canceled");
  else if (input.filter === "review" && canManage(ctx.kind)) q = q.not("needs_review", "is", null);
  else q = q.lt("scheduled_start", input.to).gt("scheduled_end", input.from);
  const { data } = await q;
  const surveys = (data ?? []) as SiteSurvey[];

  const { items, settings, availability, tech } = await enrich(ctx, surveys);
  return {
    items,
    blocks: canManage(ctx.kind) && settings.availability_mode === "weekly" ? (availability?.blocks ?? []) : [],
    viewer: ctx.kind,
    technicianId: tech?.id ?? null,
    mode: settings.availability_mode,
  };
}

// Closer names, conflict flags and the email indicator for a list of surveys.
async function enrich(ctx: Ctx, surveys: SiteSurvey[]) {
  const settings = await loadSettings(ctx.admin);
  const tech = await getTechnician(ctx.admin);
  const availability = tech ? await loadAvailabilityData(ctx.admin, tech.id) : null;

  const apptIds = [...new Set(surveys.map((s) => s.appointment_id).filter(Boolean))] as string[];
  const closerByAppt = new Map<string, string>();
  if (apptIds.length) {
    const { data: rows } = await ctx.admin
      .from("appointment_assignments")
      .select("appointment_id, profile:profiles!user_id(full_name)")
      .in("appointment_id", apptIds)
      .eq("role", "closer");
    for (const r of (rows ?? []) as unknown as { appointment_id: string; profile: { full_name: string } | null }[]) {
      const prev = closerByAppt.get(r.appointment_id);
      closerByAppt.set(r.appointment_id, [prev, r.profile?.full_name].filter(Boolean).join(", "));
    }
  }

  // Email indicator from the latest event's sends: a problem if any
  // failed or was skipped for a reason other than being turned off.
  const emailBySurvey = new Map<string, "sent" | "problem">();
  if (surveys.length) {
    const { data: logs } = await ctx.supabase
      .from("site_survey_email_log")
      .select("survey_id, status, reason, event, created_at")
      .in("survey_id", surveys.map((s) => s.id))
      .order("created_at", { ascending: false });
    const latestEvent = new Map<string, string>();
    for (const l of logs ?? []) {
      if (!latestEvent.has(l.survey_id)) latestEvent.set(l.survey_id, l.event);
      if (l.event !== latestEvent.get(l.survey_id)) continue;
      const problem = l.status === "failed" || (l.status === "skipped" && l.reason !== "turned off in settings");
      if (problem) emailBySurvey.set(l.survey_id, "problem");
      else if (l.status === "sent" && !emailBySurvey.has(l.survey_id)) emailBySurvey.set(l.survey_id, "sent");
    }
  }

  const items: SurveyListItem[] = surveys.map((s) => ({
    survey: s,
    closerName: s.appointment_id ? (closerByAppt.get(s.appointment_id) ?? null) : null,
    conflict: availability ? isConflict(s, settings, availability) : false,
    email: emailBySurvey.get(s.id) ?? "none",
  }));
  return { items, settings, availability, tech };
}

// Search every survey (any date) by customer, address, phone, email or
// closer name. Reps get only their own surveys: the final query runs
// through RLS.
export async function searchSurveys(query: string): Promise<SurveyListItem[]> {
  const ctx = await context();
  if (!ctx) return [];
  // Characters that would break PostgREST's or() syntax are dropped.
  const term = query.replace(/[%,()"\\*]/g, " ").replace(/\s+/g, " ").trim();
  if (term.length < 2) return [];
  const like = `"%${term}%"`;
  const ors = ["customer_name", "address_line", "city", "zip", "customer_phone", "customer_email"].map((c) => `${c}.ilike.${like}`);
  const digits = term.replace(/\D/g, "");
  if (digits.length >= 4 && digits.length !== term.length) ors.push(`customer_phone.ilike."%${digits}%"`);

  const { data: profs } = await ctx.admin.from("profiles").select("id").ilike("full_name", `%${term}%`).limit(50);
  if (profs?.length) {
    const { data: aa } = await ctx.admin
      .from("appointment_assignments")
      .select("appointment_id")
      .eq("role", "closer")
      .in("user_id", profs.map((p) => p.id))
      .limit(300);
    const ids = [...new Set((aa ?? []).map((r) => r.appointment_id as string))];
    if (ids.length) ors.push(`appointment_id.in.(${ids.join(",")})`);
  }

  const { data } = await ctx.supabase
    .from("site_surveys")
    .select(SURVEY_COLUMNS)
    .or(ors.join(","))
    .order("scheduled_start", { ascending: false })
    .limit(100);
  return (await enrich(ctx, (data ?? []) as SiteSurvey[])).items;
}

export type ReadyAppointment = {
  appointment_id: string;
  customer_name: string;
  address: string;
  email: string | null;
  closer_name: string | null;
  signed_at: string | null;
};

// Deals signed before survey scheduling launched were already surveyed, so
// the ready list only ever shows HICs signed on or after this LA date.
const READY_SINCE_DATE = "2026-12-18";

// Appointments with an HIC signed since launch and no live survey (one
// whose survey was canceled counts as ready again). They stay until a
// survey is booked. Leaves out appointments set to Cancelled. Tech and
// admins only.
export async function listReadyAppointments(): Promise<ReadyAppointment[]> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return [];
  const since = laToUtc(READY_SINCE_DATE, "00:00").toISOString();
  const { data: hics } = await ctx.admin
    .from("hics")
    .select("appointment_id, customer_name, customer_email, install_address_line, install_city, install_state, install_zip, completed_at, corrected_into_hic_id")
    .eq("status", "signed")
    .is("archived_at", null)
    .not("appointment_id", "is", null)
    .gte("completed_at", since)
    .order("completed_at", { ascending: false });
  // Newest signed HIC per appointment, preferring one that wasn't corrected.
  const byAppt = new Map<string, NonNullable<typeof hics>[number]>();
  for (const h of hics ?? []) {
    const cur = byAppt.get(h.appointment_id as string);
    if (!cur || (cur.corrected_into_hic_id && !h.corrected_into_hic_id)) byAppt.set(h.appointment_id as string, h);
  }
  const ids = [...byAppt.keys()];
  if (!ids.length) return [];

  const [{ data: live }, { data: appts }, { data: closers }] = await Promise.all([
    ctx.admin.from("site_surveys").select("appointment_id").in("appointment_id", ids).neq("status", "canceled"),
    ctx.admin.from("appointments").select("id, status:appointment_statuses(name)").in("id", ids),
    ctx.admin
      .from("appointment_assignments")
      .select("appointment_id, profile:profiles!user_id(full_name)")
      .in("appointment_id", ids)
      .eq("role", "closer"),
  ]);
  const taken = new Set((live ?? []).map((r) => r.appointment_id as string));
  const canceled = new Set(
    ((appts ?? []) as unknown as { id: string; status: { name: string } | null }[])
      .filter((a) => ["cancelled", "canceled"].includes((a.status?.name ?? "").toLowerCase()))
      .map((a) => a.id)
  );
  const existing = new Set((appts ?? []).map((a) => a.id as string));
  const closerBy = new Map<string, string>();
  for (const r of (closers ?? []) as unknown as { appointment_id: string; profile: { full_name: string } | null }[]) {
    const prev = closerBy.get(r.appointment_id);
    closerBy.set(r.appointment_id, [prev, r.profile?.full_name].filter(Boolean).join(", "));
  }

  return ids
    .filter((id) => existing.has(id) && !taken.has(id) && !canceled.has(id))
    .map((id) => {
      const h = byAppt.get(id)!;
      return {
        appointment_id: id,
        customer_name: h.customer_name ?? "Customer",
        address: [h.install_address_line, [h.install_city, h.install_state].filter(Boolean).join(", "), h.install_zip].filter(Boolean).join(" "),
        email: h.customer_email ?? null,
        closer_name: closerBy.get(id) ?? null,
        signed_at: h.completed_at ?? null,
      };
    });
}

// ── address matching & linking ─────────────────────────────────────────

export type AddressMatch = {
  appointment_id: string;
  match_type: "exact" | "possible";
  customer_name: string;
  address: string;
  scheduled_at: string;
  closer_name: string | null;
};

export async function matchAddress(line: string, zip: string): Promise<{ ok: true; matches: AddressMatch[] } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Not allowed." };
  const { data, error } = await ctx.supabase.rpc("site_survey_address_matches", { p_line: line, p_zip: zip });
  if (error) return { ok: false, error: error.message };
  return { ok: true, matches: (data ?? []) as AddressMatch[] };
}

export async function linkSurvey(surveyId: string, appointmentId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Not allowed." };
  const survey = await visibleSurvey(ctx, surveyId);
  if (!survey) return { ok: false, error: "Survey not found." };
  const { error } = await ctx.admin
    .from("site_surveys")
    .update({ appointment_id: appointmentId, needs_review: null, suggested_appointment_id: null })
    .eq("id", surveyId);
  if (error) return dbError(error);
  await logEvent(ctx.admin, surveyId, ctx.session.userId, "linked", { appointment_id: appointmentId, previous: survey.appointment_id });
  return { ok: true };
}

export async function dismissReview(surveyId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return { ok: false, error: "Not allowed." };
  const survey = await visibleSurvey(ctx, surveyId);
  if (!survey) return { ok: false, error: "Survey not found." };
  const { error } = await ctx.admin.from("site_surveys").update({ needs_review: null, suggested_appointment_id: null }).eq("id", surveyId);
  if (error) return { ok: false, error: error.message };
  await logEvent(ctx.admin, surveyId, ctx.session.userId, "review_dismissed", { reason: survey.needs_review });
  return { ok: true };
}

// Blocks that cover a day, for the calendar's gray bars.
export async function blocksOn(date: string): Promise<AvailabilityBlock[]> {
  const ctx = await context();
  if (!ctx || !canManage(ctx.kind)) return [];
  const tech = await getTechnician(ctx.admin);
  if (!tech) return [];
  const data = await loadAvailabilityData(ctx.admin, tech.id);
  return data.blocks.filter((b) => blockAppliesOn(b, date));
}
