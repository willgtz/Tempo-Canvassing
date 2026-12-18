import { requireSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { AppointmentsClient } from "./appointments-client";
import { loadAppointmentsWithPeople } from "@/app/admin/appointments/load-appointments";
import type { Appointment, AppointmentLead, AppointmentStatus } from "@/app/admin/appointments/types";
import type { AppointmentFormField } from "@/app/leads/types";
import type { HicFinancingType } from "./send-hic/types";

// Rep-facing equivalent of app/admin/appointments/page.tsx — same query
// shape, but run as a plain (non-admin) session, so appointments_select
// RLS (schema.sql: "admin or anyone assigned to it") already scopes this
// to just the signed-in rep's own appointments with zero manual
// filtering needed. No admin-only data fetched (no activeProfiles for
// reassignment, no appointment_detail_sections) since RepAppointmentDetail
// deliberately doesn't offer the assignment-editing UI the admin panel
// has — that stays an admin-only action either way, per
// appointment_assignments_admin_write RLS.
export default async function AppointmentsPage() {
  const session = await requireSession();
  const supabase = await createClient();

  // One round: appointments (with their leads and assignments) and the
  // small lookup tables all load together. Notes and HICs load when an
  // appointment is opened (use-appointment-extras.ts).
  const [
    { appointments, leads, assignments, error: apptError },
    { data: statuses, error: statusError },
    { data: formFields },
    { data: hicFinancingTypes },
  ] = await Promise.all([
    loadAppointmentsWithPeople(supabase),
    supabase
      .from("appointment_statuses")
      .select("id, name, color, sort_order, is_default")
      .order("sort_order"),
    // Needed for the "New Appointment" manual-entry form (Additional
    // Opener/Notes are just entries in this same admin-configured list) —
    // not used anywhere else on this page.
    supabase
      .from("appointment_form_fields")
      .select("id, label, field_type, options, is_required, sort_order")
      .order("sort_order"),
    // Send HIC's financing-type dropdown — small lookup table.
    supabase.from("hic_financing_types").select("id, key, label, is_enabled, works_like").order("sort_order"),
  ]);

  if (apptError || statusError) {
    return (
      <div className="mx-auto w-full max-w-3xl p-6 text-sm text-red-600 dark:text-red-400">
        Failed to load appointments: {(apptError ?? statusError)?.message}
      </div>
    );
  }

  return (
    <AppointmentsClient
      currentUserId={session.userId}
      appointments={(appointments ?? []) as Appointment[]}
      statuses={(statuses ?? []) as AppointmentStatus[]}
      leads={(leads ?? []) as AppointmentLead[]}
      formFields={(formFields ?? []) as AppointmentFormField[]}
      initialAssignments={assignments}
      hicFinancingTypes={(hicFinancingTypes ?? []) as HicFinancingType[]}
    />
  );
}
