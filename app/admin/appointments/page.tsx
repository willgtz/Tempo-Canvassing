import { createClient } from "@/lib/supabase/server";
import { getAdminSession } from "@/lib/auth/admin";
import { AppointmentsExplorer } from "./appointments-explorer";
import { loadAppointmentsWithPeople } from "./load-appointments";
import type { ActiveProfile, Appointment, AppointmentLead, AppointmentStatus } from "./types";
import type { AppointmentFormField } from "@/app/leads/types";
import type { HicFinancingType } from "@/app/appointments/send-hic/types";

// Fallback if appointment_detail_sections is empty (e.g. migration not
// yet run) — matches the seeded default in schema.sql exactly.
const DEFAULT_SECTION_ORDER = ["lead", "schedule", "assigned", "submission_details", "status", "notes"];

export default async function AppointmentsPage() {
  const session = await getAdminSession();
  if (!session) {
    return (
      <div className="mx-auto w-full max-w-3xl p-6 text-sm text-red-600 dark:text-red-400">
        Unauthorized.
      </div>
    );
  }

  const supabase = await createClient();

  // One round: appointments (with their leads and assignments) and the
  // lookup tables load together. Notes and HICs load when an appointment
  // is opened (app/appointments/use-appointment-extras.ts).
  const [
    { appointments, leads, assignments, error: apptError },
    { data: statuses, error: statusError },
    { data: formFields },
    { data: activeProfiles },
    { data: detailSections },
    { data: hicFinancingTypes },
  ] = await Promise.all([
    loadAppointmentsWithPeople(supabase),
    supabase
      .from("appointment_statuses")
      .select("id, name, color, sort_order, is_default")
      .order("sort_order"),
    supabase
      .from("appointment_form_fields")
      .select("id, label, field_type, options, is_required, sort_order")
      .order("sort_order"),
    supabase.from("profiles").select("id, full_name").eq("active", true).order("full_name"),
    supabase.from("appointment_detail_sections").select("key").order("sort_order"),
    supabase.from("hic_financing_types").select("id, key, label, is_enabled, works_like").order("sort_order"),
  ]);

  const sectionOrder = detailSections?.length
    ? detailSections.map((s) => s.key)
    : DEFAULT_SECTION_ORDER;

  if (apptError || statusError) {
    return (
      <div className="mx-auto w-full max-w-3xl p-6 text-sm text-red-600 dark:text-red-400">
        Failed to load appointments: {(apptError ?? statusError)?.message}
      </div>
    );
  }

  return (
    // flex-1 + min-h-0 chain from here down through AppointmentsExplorer
    // into AppointmentsCalendar — same reasoning as the rep Appointments
    // page: the calendar needs a real height to fill instead of the page
    // just growing to fit 24 hour rows.
    <div className="duo-compact-page mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col overflow-hidden px-2 pb-1 pt-2 sm:px-3 md:px-6 md:pb-3 md:pt-3">
      {/* Title lives inside AppointmentsExplorer's own compact bar now,
          on every viewport (not just mobile) — the separate desktop-only
          title/description block that used to live here was pushing
          the calendar down for no real benefit once the filter row
          below it was compacted the same way. */}
      <AppointmentsExplorer
        title="Appointments"
        initialAppointments={(appointments ?? []) as Appointment[]}
        statuses={(statuses ?? []) as AppointmentStatus[]}
        formFields={(formFields ?? []) as AppointmentFormField[]}
        leads={(leads ?? []) as AppointmentLead[]}
        initialAssignments={assignments}
        activeProfiles={(activeProfiles ?? []) as ActiveProfile[]}
        sectionOrder={sectionOrder}
        currentUserId={session.userId}
        hicFinancingTypes={(hicFinancingTypes ?? []) as HicFinancingType[]}
      />
    </div>
  );
}
