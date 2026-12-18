import "server-only";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";
import type { createClient } from "@/lib/supabase/server";
import type { Appointment, AppointmentAssignment, AppointmentLead } from "./types";

type Row = Appointment & {
  lead: AppointmentLead | null;
  appointment_assignments: {
    id: string;
    appointment_id: string;
    user_id: string;
    role: "opener" | "closer";
    profiles: { full_name: string } | null;
  }[];
};

// Every appointment the signed-in user can see, with its lead and its
// opener/closer assignments, in one paginated request.
//
// Runs on the user's own (RLS) client, and embedded rows are filtered by
// their own tables' RLS, so this returns exactly what the old separate
// appointments / leads.in(ids) / assignments.in(ids) queries returned. It
// also fixes two problems with those: the old queries weren't paginated,
// so anything past Supabase's 1000-row cap was silently dropped (there are
// already over 1000 assignments), and the long id lists made very long URLs.
export async function loadAppointmentsWithPeople(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data: rows, error } = await fetchAllRows<Row>((from, to) =>
    supabase
      .from("appointments")
      .select(
        "id, lead_id, scheduled_at, status_id, custom_field_responses, created_by, created_at, updated_at, deal_submitted_at, origin_appointment_id, " +
          "lead:leads!appointments_lead_id_fkey(id, first_name, last_name, address_line, city, state, zipcode, phone, lat, lng), " +
          "appointment_assignments(id, appointment_id, user_id, role, profiles!user_id(full_name))"
      )
      .order("scheduled_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>
  );

  const appointments: Appointment[] = [];
  const leadsById = new Map<string, AppointmentLead>();
  const assignments: AppointmentAssignment[] = [];
  for (const { lead, appointment_assignments, ...appointment } of rows) {
    appointments.push(appointment);
    if (lead) leadsById.set(lead.id, lead);
    for (const a of appointment_assignments ?? []) {
      assignments.push({
        id: a.id,
        appointment_id: a.appointment_id,
        user_id: a.user_id,
        role: a.role,
        full_name: a.profiles?.full_name ?? "Unknown",
      });
    }
  }
  return { appointments, leads: [...leadsById.values()], assignments, error };
}
