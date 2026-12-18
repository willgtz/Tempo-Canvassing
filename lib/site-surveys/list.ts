import "server-only";
import type { UserSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AvailabilityBlock } from "./availability";
import { getTechnician, isConflict, loadAvailabilityData, loadSettings, viewerKind } from "./server";
import { SURVEY_COLUMNS, type SiteSurvey, type SurveyViewerKind } from "./types";

// Survey listing shared by the listSurveys / searchSurveys actions and the
// Site Surveys page (which loads the first day on the server). Kept out of
// app/site-surveys/actions.ts on purpose: every export of a "use server"
// file becomes a public endpoint, and these take a context object.

export type Ctx = {
  session: UserSession;
  kind: SurveyViewerKind;
  // The signed-in user's client: RLS decides which surveys and email logs
  // they can see. Never swap this for `admin` when reading surveys.
  supabase: Awaited<ReturnType<typeof createClient>>;
  // Service role, for settings/availability/closer names only.
  admin: ReturnType<typeof createAdminClient>;
};

export async function surveyContext(session: UserSession): Promise<Ctx> {
  return { session, kind: viewerKind(session), supabase: await createClient(), admin: createAdminClient() };
}

export const canManage = (kind: SurveyViewerKind) => kind === "admin" || kind === "tech";

export type SurveyListItem = {
  survey: SiteSurvey;
  closerName: string | null;
  conflict: boolean;
  email: "sent" | "problem" | "none";
};

export type SurveyListResult = {
  items: SurveyListItem[];
  blocks: AvailabilityBlock[];
  viewer: SurveyViewerKind;
  technicianId: string | null;
  mode: string;
};

// Settings, the technician and their availability: independent of which
// surveys are listed, so they load alongside the survey query.
function loadShared(admin: Ctx["admin"]) {
  return Promise.all([
    loadSettings(admin),
    getTechnician(admin).then(async (tech) => ({ tech, availability: tech ? await loadAvailabilityData(admin, tech.id) : null })),
  ]);
}

export async function listSurveysFor(
  ctx: Ctx,
  input: { from: string; to: string; filter?: "all" | "unlinked" | "review" }
): Promise<SurveyListResult> {
  const shared = loadShared(ctx.admin);
  let q = ctx.supabase.from("site_surveys").select(SURVEY_COLUMNS).order("scheduled_start");
  if (input.filter === "unlinked" && canManage(ctx.kind)) q = q.is("appointment_id", null).neq("status", "canceled");
  else if (input.filter === "review" && canManage(ctx.kind)) q = q.not("needs_review", "is", null);
  else q = q.lt("scheduled_start", input.to).gt("scheduled_end", input.from);
  const { data } = await q;
  const surveys = (data ?? []) as SiteSurvey[];

  const { items, settings, availability, tech } = await enrich(ctx, surveys, shared);
  return {
    items,
    blocks: canManage(ctx.kind) && settings.availability_mode === "weekly" ? (availability?.blocks ?? []) : [],
    viewer: ctx.kind,
    technicianId: tech?.id ?? null,
    mode: settings.availability_mode,
  };
}

// Closer names, conflict flags and the email indicator for a list of
// surveys. The lookups don't depend on each other, so they run together.
export async function enrich(ctx: Ctx, surveys: SiteSurvey[], shared: ReturnType<typeof loadShared> = loadShared(ctx.admin)) {
  const apptIds = [...new Set(surveys.map((s) => s.appointment_id).filter(Boolean))] as string[];

  const [[settings, { tech, availability }], closerRows, logs] = await Promise.all([
    shared,
    apptIds.length
      ? ctx.admin
          .from("appointment_assignments")
          .select("appointment_id, profile:profiles!user_id(full_name)")
          .in("appointment_id", apptIds)
          .eq("role", "closer")
          .then((r) => r.data ?? [])
      : Promise.resolve([]),
    surveys.length
      ? ctx.supabase
          .from("site_survey_email_log")
          .select("survey_id, status, reason, event, created_at")
          .in("survey_id", surveys.map((s) => s.id))
          .order("created_at", { ascending: false })
          .then((r) => r.data ?? [])
      : Promise.resolve([]),
  ]);

  const closerByAppt = new Map<string, string>();
  for (const r of closerRows as unknown as { appointment_id: string; profile: { full_name: string } | null }[]) {
    const prev = closerByAppt.get(r.appointment_id);
    closerByAppt.set(r.appointment_id, [prev, r.profile?.full_name].filter(Boolean).join(", "));
  }

  // Email indicator from the latest event's sends: a problem if any
  // failed or was skipped for a reason other than being turned off.
  const emailBySurvey = new Map<string, "sent" | "problem">();
  const latestEvent = new Map<string, string>();
  for (const l of logs as { survey_id: string; status: string; reason: string | null; event: string }[]) {
    if (!latestEvent.has(l.survey_id)) latestEvent.set(l.survey_id, l.event);
    if (l.event !== latestEvent.get(l.survey_id)) continue;
    const problem = l.status === "failed" || (l.status === "skipped" && l.reason !== "turned off in settings");
    if (problem) emailBySurvey.set(l.survey_id, "problem");
    else if (l.status === "sent" && !emailBySurvey.has(l.survey_id)) emailBySurvey.set(l.survey_id, "sent");
  }

  const items: SurveyListItem[] = surveys.map((s) => ({
    survey: s,
    closerName: s.appointment_id ? (closerByAppt.get(s.appointment_id) ?? null) : null,
    conflict: availability ? isConflict(s, settings, availability) : false,
    email: emailBySurvey.get(s.id) ?? "none",
  }));
  return { items, settings, availability, tech };
}
