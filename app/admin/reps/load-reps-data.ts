import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";

// Shared by both the Manage (active) and Inactive tabs — both need the
// full, unfiltered profile set to build managerOptions/nameById (an
// active rep can report to a manager who's since gone inactive, and zip
// history can reference someone no longer active too), even though each
// page only renders one active/inactive slice of it.
export async function loadRepsData() {
  const supabase = await createClient();

  const [
    { data: profiles, error },
    { data: assignments, error: assignmentsError },
    { data: historyRows, error: historyError },
    { data: leadZipRows, error: leadZipsError },
    { data: teams, error: teamsError },
    { data: memberships, error: membershipsError },
    { data: companyAccess, error: companyAccessError },
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select(
        "id, full_name, email, phone, role, active, manager_id, excluded_from_leaderboard, name_pending"
      )
      .order("full_name"),
    supabase
      .from("zip_assignments")
      .select("id, user_id, zipcode")
      .is("unassigned_at", null)
      .order("zipcode"),
    // Full history (not filtered to active) — zip_assignments already
    // preserves it via assigned_at/unassigned_at (a soft-close on
    // unassign, never a delete — see unassignZip in actions.ts), this
    // is just the first query anywhere that actually reads the
    // closed-out rows.
    supabase
      .from("zip_assignments")
      .select("id, user_id, zipcode, assigned_at, assigned_by, unassigned_at, unassigned_by")
      .order("assigned_at", { ascending: false }),
    // One row per lead (not distinct) — tallied into per-zip counts below,
    // which also gives the "unassigned zips" card a lead count for free.
    // Same filter assign_all_zips (schema.sql) uses for "real, current"
    // zips. Paginated: this table can plausibly exceed Supabase's default
    // 1000-row response cap once a company's been canvassing a while.
    fetchAllRows<{ zipcode: string }>((from, to) =>
      supabase
        .from("leads")
        .select("zipcode")
        .is("deleted_at", null)
        .order("id")
        .range(from, to)
    ),
    supabase.from("teams").select("id, name").order("name"),
    supabase.from("team_memberships").select("user_id, team_id"),
    supabase.from("company_dashboard_access").select("user_id, sections"),
  ]);

  const loadError =
    error ?? assignmentsError ?? historyError ?? leadZipsError ?? teamsError ?? membershipsError ?? companyAccessError ?? null;

  const managerOptions = (profiles ?? []).filter((p) =>
    ["team_lead", "admin", "super_admin"].includes(p.role)
  );
  const nameById = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));
  const teamNameById = new Map((teams ?? []).map((t) => [t.id, t.name]));

  // Multi-team: each user can now have any number of rows here, not just
  // zero-or-one — this map is the read side RepCard/TeamsClient use to
  // display "Teams: A, B" instead of a single team.
  const teamIdsByUser = new Map<string, string[]>();
  for (const m of memberships ?? []) {
    const list = teamIdsByUser.get(m.user_id) ?? [];
    list.push(m.team_id);
    teamIdsByUser.set(m.user_id, list);
  }

  const assignmentsByUser = new Map<string, { id: string; zipcode: string }[]>();
  for (const a of assignments ?? []) {
    const list = assignmentsByUser.get(a.user_id) ?? [];
    list.push({ id: a.id, zipcode: a.zipcode });
    assignmentsByUser.set(a.user_id, list);
  }

  const historyByUser = new Map<
    string,
    {
      id: string;
      zipcode: string;
      assignedAt: string;
      assignedByName: string | null;
      unassignedAt: string | null;
      unassignedByName: string | null;
    }[]
  >();
  for (const h of historyRows ?? []) {
    const list = historyByUser.get(h.user_id) ?? [];
    list.push({
      id: h.id,
      zipcode: h.zipcode,
      assignedAt: h.assigned_at,
      assignedByName: h.assigned_by ? (nameById.get(h.assigned_by) ?? "Unknown") : null,
      unassignedAt: h.unassigned_at,
      unassignedByName: h.unassigned_by ? (nameById.get(h.unassigned_by) ?? "Unknown") : null,
    });
    historyByUser.set(h.user_id, list);
  }

  // A zip counts as "assigned" if ANY rep currently covers it — flattened
  // across every user's active assignments (assignmentsByUser above),
  // not a second query.
  const assignedZips = new Set<string>();
  for (const list of assignmentsByUser.values()) {
    for (const a of list) assignedZips.add(a.zipcode);
  }

  const leadCountByZip = new Map<string, number>();
  for (const row of leadZipRows) {
    leadCountByZip.set(row.zipcode, (leadCountByZip.get(row.zipcode) ?? 0) + 1);
  }

  const unassignedZips = Array.from(leadCountByZip.entries())
    .filter(([zipcode]) => !assignedZips.has(zipcode))
    .map(([zipcode, leadCount]) => ({ zipcode, leadCount }))
    .sort((a, b) => b.leadCount - a.leadCount);

  const sectionsByUser = new Map((companyAccess ?? []).map((a) => [a.user_id as string, a.sections as string[]]));

  return {
    error: loadError,
    profiles: (profiles ?? []).map((p) => ({ ...p, company_dashboard_sections: sectionsByUser.get(p.id) ?? [] })),
    managerOptions,
    nameById,
    assignmentsByUser,
    historyByUser,
    unassignedZips,
    teams: teams ?? [],
    teamNameById,
    teamIdsByUser,
  };
}
