import { requireSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";
import { LeadsExplorer } from "./leads-explorer";
import type { AppointmentFormField, Disposition, Lead, Profile } from "./types";
import { SPECIAL_LIST_COLUMNS, type SpecialList } from "@/lib/special-lists";

type RawLeadRow = Omit<Lead, "entered_by_name"> & {
  profiles: { full_name: string } | null;
};

export default async function LeadsPage() {
  const session = await requireSession();
  const supabase = await createClient();
  const isAdmin = session.role === "admin" || session.role === "super_admin";

  // Rep-filter dropdown scoping: a team_lead should only be able to
  // browse/preview teammates (the admin-managed Teams grouping —
  // team_memberships, possibly several teams at once — unrelated to the
  // manager_id hierarchy), never the whole company roster. If they're
  // not on any team at all, there's nothing to scope to, so they get no
  // rep options. Admin/super_admin are unrestricted (existing
  // behavior); a plain rep never uses this (see canFilterByRep below),
  // so their query is skipped entirely.
  let profilesQuery = supabase.from("profiles").select("id, full_name, role, active").order("full_name");
  if (session.role === "rep") {
    // Never shown to a rep (canFilterByRep is false) — skip the round trip.
    profilesQuery = profilesQuery.eq("id", session.userId).limit(0);
  } else if (session.role === "team_lead") {
    const { data: ownMemberships } = await supabase
      .from("team_memberships")
      .select("team_id")
      .eq("user_id", session.userId);
    if (!ownMemberships || ownMemberships.length === 0) {
      profilesQuery = profilesQuery.eq("id", session.userId).limit(0);
    } else {
      // teammate_ids (schema.sql) is security definer and returns the
      // union of every OTHER member across all of the caller's teams —
      // exactly the roster this dropdown needs, plus self so they can
      // still pick "(me)" like before.
      const { data: teammateIds } = await supabase.rpc("teammate_ids", { uid: session.userId });
      profilesQuery = profilesQuery.in("id", [session.userId, ...(teammateIds ?? [])]);
    }
  }

  // No manual zip filtering here — leads_select RLS (schema.sql) already
  // scopes this to whatever the signed-in user is allowed to see: their own
  // active zip assignments for a rep, + subordinates' for a team_lead, or
  // everything for admin/super_admin.
  const [
    { data: leads, error: leadsError },
    { data: dispositions, error: dispositionsError },
    { data: appointmentFormFields, error: appointmentFormFieldsError },
    { data: radiusRow, error: radiusError },
    { data: profiles, error: profilesError },
    { data: specialLists, error: specialListsError },
    { data: soldSpecialLeadIds },
    { data: specialListAccess },
  ] = await Promise.all([
    fetchAllRows((from, to) =>
      supabase
        .from("leads")
        .select(
          "id, first_name, last_name, address_line, city, state, zipcode, phone, lat, lng, geocode_precision, disposition_id, prior_sale_date, is_manual, entered_by, special_list_id, profiles!entered_by(full_name), created_at, updated_at"
        )
        // id as a secondary, unique sort key — see fetch-all-rows.ts's
        // comment: .range() pagination needs a fully deterministic order,
        // and a bulk CSV insert commonly gives every row the same
        // created_at.
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to)
    ),
    supabase.from("dispositions").select("id, name, color, sort_order, special_only, system_only").order("sort_order"),
    // Same admin-configurable question list the iOS app's NewAppointmentSheet
    // renders — fetched once here (small, mostly-static, same treatment as
    // dispositions above) rather than lazily per-lead like notes/history.
    supabase
      .from("appointment_form_fields")
      .select("id, label, field_type, options, is_required, sort_order")
      .order("sort_order"),
    // Drives the client-side "too far to count as a door knock" notice —
    // purely advisory; the DB trigger (compute_door_knock_verification)
    // is the real system of record and always recomputes server-side
    // regardless of what the client sends. Same app_settings row the
    // admin settings page (app/admin/reps/settings) reads/writes.
    supabase.from("app_settings").select("value").eq("key", "door_knock_radius_feet").single(),
    // Full active-profile list for admin/super_admin — used to populate
    // the rep filter dropdown with every rep, regardless of whether they
    // hold a direct zip assignment, since a rep can now also see leads
    // purely through team-based sharing. A team_lead gets this scoped
    // above to just their own teammates; a plain rep gets an empty
    // result (canFilterByRep is false, so the dropdown never renders).
    // That rep's true effective zips/teammates are fetched on demand
    // (see /api/reps/[repId]/effective-zips) once actually selected.
    profilesQuery,
    // special_lists_select RLS returns every list to an admin and only
    // the lists this user was granted to anyone else.
    supabase.from("special_lists").select(SPECIAL_LIST_COLUMNS).order("name"),
    // Special leads whose appointment was marked sold — they stay in the
    // list view but leave the map.
    supabase.rpc("special_leads_hidden_by_appointment"),
    // Admin-only: who holds which list, for the rep-preview filter.
    isAdmin
      ? supabase.from("special_list_access").select("list_id, user_id")
      : Promise.resolve({ data: [] as { list_id: string; user_id: string }[], error: null }),
  ]);

  if (leadsError || dispositionsError) {
    return (
      <div className="mx-auto w-full max-w-6xl p-6 text-sm text-red-600 dark:text-red-400">
        Failed to load leads: {leadsError?.message ?? dispositionsError?.message}
      </div>
    );
  }

  // Non-blocking, unlike the errors above — Appointments is an additive
  // feature on top of core leads functionality (e.g. the 2026-08-04
  // migration not having run yet on this Supabase project shouldn't take
  // down the whole leads page). Just means "Set Appointment" renders with
  // no extra questions beyond the fixed date/time until it's fixed.
  if (appointmentFormFieldsError) {
    console.error("Failed to load appointment_form_fields:", appointmentFormFieldsError.message);
  }
  // Same non-blocking treatment — worst case the client-side "too far"
  // notice falls back to the schema's own default (150ft, matching the
  // row app_settings ships with) rather than taking down the whole page.
  if (radiusError) {
    console.error("Failed to load door_knock_radius_feet:", radiusError.message);
  }
  // Non-blocking — worst case the rep filter dropdown just won't have
  // any options beyond "All reps", degrading gracefully rather than
  // taking down the whole page.
  if (profilesError) {
    console.error("Failed to load profiles for rep filter:", profilesError.message);
  }

  // Non-blocking — without lists, special leads still load but show as
  // plain pins.
  if (specialListsError) {
    console.error("Failed to load special_lists:", specialListsError.message);
  }

  const transformedLeads: Lead[] = ((leads ?? []) as unknown as RawLeadRow[]).map((l) => ({
    ...l,
    entered_by_name: l.profiles?.full_name ?? null,
  }));

  return (
    <LeadsExplorer
      leads={transformedLeads}
      loadId={crypto.randomUUID()}
      dispositions={(dispositions ?? []) as Disposition[]}
      profiles={(profiles ?? []) as Profile[]}
      appointmentFormFields={(appointmentFormFields ?? []) as AppointmentFormField[]}
      doorKnockRadiusFeet={typeof radiusRow?.value === "number" ? radiusRow.value : 150}
      currentUserId={session.userId}
      canFilterByRep={session.role === "team_lead" || session.role === "admin" || session.role === "super_admin"}
      isAdmin={isAdmin}
      specialLists={(specialLists ?? []) as SpecialList[]}
      soldSpecialLeadIds={(soldSpecialLeadIds ?? []) as string[]}
      specialListAccess={specialListAccess ?? []}
      canArchive={session.role === "team_lead" || session.role === "admin" || session.role === "super_admin"}
      mapboxAccessToken={process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN ?? ""}
    />
  );
}
