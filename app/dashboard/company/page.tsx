import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";
import {
  laDateOnly,
  type AppointmentAssignmentRow,
  type AppointmentNoteRow,
  type StatAppointment,
  type StatLead,
} from "@/lib/dashboard/stats";

type DispositionHistoryRow = { lead_id: string; user_id: string; new_value: string | null; changed_at: string };
import { needsDataset, type DashboardDataset } from "@/lib/dashboard/company-sections";
import { getCompanyDashboardSections } from "@/lib/dashboard/company-access";
import { AdminDashboardClient } from "@/app/admin/dashboard/admin-dashboard-client";
import { DashboardTabs } from "@/components/dashboard/dashboard-tabs";

type Result<T> = { data: T[]; error: { message: string } | null };
const none = <T,>(): Promise<Result<T>> => Promise.resolve({ data: [], error: null });

// A team lead's read-only view of the company dashboard, limited to the
// sections an admin gave them (company_dashboard_access). Company-wide
// rows are read with the service-role client — RLS would only show
// their own team's — but only for the sections they hold, so nothing
// else ever reaches their browser. Door-knock numbers go through the
// normal client: can_view_door_knock_count already opens company-wide
// counts for a team lead with any door-knock section.
export default async function CompanyDashboardPage() {
  const session = await requireSession();
  const supabase = await createClient();
  const sections = await getCompanyDashboardSections(supabase, session);
  if (sections.length === 0) redirect("/dashboard");

  const allowed = new Set(sections);
  const needs = (dataset: DashboardDataset) => needsDataset(allowed, dataset);
  const admin = createAdminClient();

  const now = new Date();
  const laToday = laDateOnly(now);
  const laFirstOfMonth = `${laToday.slice(0, 7)}-01`;

  const [
    leads,
    activeLeadIds,
    doorKnockCounts,
    doorKnockCountsToday,
    dispositions,
    profiles,
    teamZips,
    goalRows,
    dispositionHistory,
    leadNotes,
    appointments,
    appointmentAssignments,
    appointmentNotes,
    appointmentStatuses,
    teamMemberships,
    teams,
  ] = await Promise.all([
    needs("leads")
      ? fetchAllRows<StatLead>((from, to) =>
          admin
            .from("leads")
            .select("id, disposition_id, zipcode, lat, is_manual, entered_by, created_at")
            .is("deleted_at", null)
            .is("archived_at", null)
            .order("id")
            .range(from, to)
        )
      : none<StatLead>(),
    // Notes only count on live leads (same as what an admin's RLS shows).
    needs("leadNotes")
      ? fetchAllRows<{ id: string }>((from, to) =>
          admin.from("leads").select("id").is("deleted_at", null).is("archived_at", null).order("id").range(from, to)
        )
      : none<{ id: string }>(),
    needs("doorKnockMonth")
      ? supabase.rpc("door_knock_counts", { from_date: laFirstOfMonth, to_date: laToday })
      : none(),
    needs("doorKnockToday") ? supabase.rpc("door_knock_counts", { from_date: laToday, to_date: laToday }) : none(),
    supabase.from("dispositions").select("id, name, color, sort_order").order("sort_order"),
    supabase.from("profiles").select("id, full_name, role, active").order("full_name"),
    needs("teamZips")
      ? admin.from("zip_assignments").select("user_id, zipcode, profile:profiles!user_id(full_name)").is("unassigned_at", null)
      : none(),
    needs("doorKnockGoals") ? supabase.rpc("door_knock_goal_progress") : none(),
    needs("dispositionHistory")
      ? fetchAllRows<DispositionHistoryRow>((from, to) =>
          admin
            .from("lead_history")
            .select("lead_id, user_id, new_value, changed_at")
            .eq("field_changed", "disposition")
            .eq("source", "user")
            .order("id")
            .range(from, to)
        )
      : none<DispositionHistoryRow>(),
    needs("leadNotes")
      ? fetchAllRows<{ lead_id: string; created_at: string }>((from, to) =>
          admin.from("lead_notes").select("lead_id, created_at").is("deleted_at", null).order("id").range(from, to)
        )
      : none<{ lead_id: string; created_at: string }>(),
    needs("appointments")
      ? fetchAllRows<StatAppointment>((from, to) =>
          admin
            .from("appointments")
            .select("id, lead_id, scheduled_at, status_id, created_by, created_at")
            .order("id")
            .range(from, to)
        )
      : none<StatAppointment>(),
    needs("appointmentAssignments")
      ? fetchAllRows<AppointmentAssignmentRow>((from, to) =>
          admin.from("appointment_assignments").select("appointment_id, user_id, role").order("id").range(from, to)
        )
      : none<AppointmentAssignmentRow>(),
    needs("appointmentNotes")
      ? fetchAllRows<AppointmentNoteRow>((from, to) =>
          admin.from("appointment_notes").select("appointment_id, user_id").order("id").range(from, to)
        )
      : none<AppointmentNoteRow>(),
    supabase.from("appointment_statuses").select("id, name, color, sort_order, is_default").order("sort_order"),
    supabase.from("team_memberships").select("user_id, team_id"),
    supabase.from("teams").select("id, name").order("name"),
  ]);

  // Lead names only for appointments still in Assigned — the stale list
  // is the one place names show, and it only ever lists those.
  let leadNames: { id: string; first_name: string | null; last_name: string | null }[] = [];
  let leadNamesError: { message: string } | null = null;
  if (needs("staleLeadNames")) {
    const assignedStatusId = (appointmentStatuses.data ?? []).find((s) => s.name === "Assigned")?.id;
    const leadIds = Array.from(
      new Set(
        ((appointments.data ?? []) as { lead_id: string; status_id: string }[])
          .filter((a) => a.status_id === assignedStatusId)
          .map((a) => a.lead_id)
      )
    );
    for (let i = 0; i < leadIds.length && !leadNamesError; i += 200) {
      const { data, error } = await admin
        .from("leads")
        .select("id, first_name, last_name")
        .in("id", leadIds.slice(i, i + 200));
      if (error) leadNamesError = error;
      else leadNames = leadNames.concat(data ?? []);
    }
  }

  const error =
    leads.error ??
    activeLeadIds.error ??
    doorKnockCounts.error ??
    doorKnockCountsToday.error ??
    dispositions.error ??
    profiles.error ??
    teamZips.error ??
    goalRows.error ??
    dispositionHistory.error ??
    leadNotes.error ??
    appointments.error ??
    appointmentAssignments.error ??
    appointmentNotes.error ??
    appointmentStatuses.error ??
    teamMemberships.error ??
    teams.error ??
    leadNamesError;

  if (error) {
    return (
      <>
        <DashboardTabs active="company" />
        <div className="mx-auto w-full max-w-6xl p-6 text-sm text-red-600 dark:text-red-400">
          Failed to load the company dashboard: {error.message}
        </div>
      </>
    );
  }

  const liveLeadIds = new Set(activeLeadIds.data.map((l) => l.id));

  return (
    <>
      <DashboardTabs active="company" />
      <AdminDashboardClient
        allowedSections={sections}
        leads={leads.data ?? []}
        doorKnockCounts={doorKnockCounts.data ?? []}
        doorKnockCountsToday={doorKnockCountsToday.data ?? []}
        dispositions={dispositions.data ?? []}
        profiles={profiles.data ?? []}
        teamZips={((teamZips.data ?? []) as unknown as { user_id: string; zipcode: string; profile: { full_name: string } | null }[]).map(
          (z) => ({ user_id: z.user_id, zipcode: z.zipcode, full_name: z.profile?.full_name ?? "" })
        )}
        doorKnockGoals={goalRows.data ?? []}
        dispositionHistory={dispositionHistory.data ?? []}
        leadNotes={leadNotes.data.filter((n) => liveLeadIds.has(n.lead_id))}
        appointments={appointments.data ?? []}
        appointmentAssignments={appointmentAssignments.data ?? []}
        appointmentNotes={appointmentNotes.data ?? []}
        appointmentStatuses={appointmentStatuses.data ?? []}
        teamMemberships={teamMemberships.data ?? []}
        teams={teams.data ?? []}
        leadNames={leadNames}
        today={laToday}
      />
    </>
  );
}
