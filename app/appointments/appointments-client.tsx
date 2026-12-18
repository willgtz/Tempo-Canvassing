"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useAppointmentExtras } from "./use-appointment-extras";
import { AppointmentsCalendar } from "@/app/admin/appointments/appointments-calendar";
import { AppointmentFilterSheet, useAppointmentFilters } from "@/app/admin/appointments/appointment-filters";
import { AppointmentsList } from "./appointments-list";
import { RepAppointmentDetail } from "./rep-appointment-detail";
import { AddMyManualAppointmentModal } from "./add-my-manual-appointment-modal";
import { cn } from "@/components/ui/cn";
import type {
  Appointment,
  AppointmentAssignment,
  AppointmentLead,
  AppointmentStatus,
} from "@/app/admin/appointments/types";
import type { AppointmentFormField } from "@/app/leads/types";
import type { HicFinancingType } from "./send-hic/types";

export function AppointmentsClient({
  currentUserId,
  appointments,
  statuses,
  leads,
  formFields,
  initialAssignments,
  hicFinancingTypes,
}: {
  currentUserId: string;
  appointments: Appointment[];
  statuses: AppointmentStatus[];
  leads: AppointmentLead[];
  formFields: AppointmentFormField[];
  initialAssignments: AppointmentAssignment[];
  hicFinancingTypes: HicFinancingType[];
}) {
  const [appointmentsState, setAppointmentsState] = useState(appointments);
  const [leadsState, setLeadsState] = useState(leads);
  // Not stateful — this view has no way to change who's assigned
  // (that's admin-only, per appointment_assignments_admin_write RLS),
  // so the initial fetch is all it'll ever show.
  const assignments = initialAssignments;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Notes and HICs for the open appointment, loaded when it opens.
  // Archived HICs stay hidden here, as before.
  const { notes, setNotes, hics, setHics, status: extrasStatus, retry: retryExtras } = useAppointmentExtras(selectedId, {
    includeArchivedHics: false,
    // New server data (Refresh / revalidatePath) re-fetches notes and HICs.
    refreshToken: appointments,
  });
  const [showAddAppointment, setShowAddAppointment] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const router = useRouter();
  const [isRefreshing, startRefresh] = useTransition();

  const leadById = useMemo(() => new Map(leadsState.map((l) => [l.id, l])), [leadsState]);
  // Same search and filters as the admin page (no CSV export here).
  const f = useAppointmentFilters(appointmentsState, assignments, leadById);
  const selected = appointmentsState.find((a) => a.id === selectedId) ?? null;

  return (
    // Same layout as the site survey calendar: one compact toolbar row
    // (inside AppointmentsCalendar), then the calendar fills the rest.
    <div
      className={cn(
        "duo-compact-page mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col overflow-hidden px-2 pb-1 pt-2 sm:px-3 md:px-6 md:pb-3 md:pt-3",
        selected && "duo-side-content"
      )}
    >
      {appointmentsState.length === 0 ? (
        <div className="space-y-3">
          <p className="text-sm italic text-black/50 dark:text-white/50">No appointments assigned to you yet.</p>
          <button
            type="button"
            onClick={() => setShowAddAppointment(true)}
            className="h-8 rounded-full bg-blue-600 px-3.5 text-xs font-semibold text-white active:bg-blue-700"
          >
            + New Appointment
          </button>
        </div>
      ) : (
        <AppointmentsCalendar
          appointments={f.visible}
          statuses={statuses}
          leadById={leadById}
          assignments={assignments}
          onSelect={setSelectedId}
          filterCount={f.activeFilterCount}
          onOpenFilters={() => setShowFilters(true)}
          searchText={f.searchText}
          onSearchChange={f.setSearchText}
          onAdd={() => setShowAddAppointment(true)}
          listContent={
            f.visible.length === 0 ? (
              <p className="py-2 text-sm italic text-black/50 dark:text-white/50">No appointments match your search/filters.</p>
            ) : (
              <AppointmentsList appointments={f.visible} statuses={statuses} leadById={leadById} onSelect={setSelectedId} />
            )
          }
        />
      )}

      {showFilters && (
        <AppointmentFilterSheet
          f={f}
          statuses={statuses}
          onClose={() => setShowFilters(false)}
          onRefresh={() => startRefresh(() => router.refresh())}
          isRefreshing={isRefreshing}
        />
      )}

      {selected && (
        <RepAppointmentDetail
          key={selected.id}
          appointment={selected}
          lead={leadById.get(selected.lead_id) ?? null}
          statuses={statuses}
          formFields={formFields}
          currentUserId={currentUserId}
          assignments={assignments.filter((a) => a.appointment_id === selected.id)}
          notes={notes.filter((n) => n.appointment_id === selected.id)}
          hicFinancingTypes={hicFinancingTypes}
          hics={hics.filter((h) => h.appointment_id === selected.id)}
          extrasStatus={extrasStatus}
          onRetryExtras={retryExtras}
          onClose={() => setSelectedId(null)}
          onStatusChanged={(appointmentId, statusId) => {
            setAppointmentsState((prev) =>
              prev.map((a) => (a.id === appointmentId ? { ...a, status_id: statusId } : a))
            );
          }}
          onScheduledAtChanged={(appointmentId, scheduledAt) => {
            setAppointmentsState((prev) =>
              prev.map((a) => (a.id === appointmentId ? { ...a, scheduled_at: scheduledAt } : a))
            );
          }}
          onNoteAdded={(note) => setNotes((prev) => [note, ...prev])}
          onDealSubmitted={(appointmentId, dealSubmittedAt) => {
            setAppointmentsState((prev) =>
              prev.map((a) => (a.id === appointmentId ? { ...a, deal_submitted_at: dealSubmittedAt } : a))
            );
          }}
          onHicChanged={(hic) =>
            setHics((prev) => (prev.some((h) => h.id === hic.id) ? prev.map((h) => (h.id === hic.id ? hic : h)) : [hic, ...prev]))
          }
        />
      )}

      {showAddAppointment && (
        <AddMyManualAppointmentModal
          formFields={formFields}
          onClose={() => setShowAddAppointment(false)}
          onCreated={(appointment, lead) => {
            setAppointmentsState((prev) => [...prev, appointment]);
            setLeadsState((prev) => [...prev, lead]);
            setShowAddAppointment(false);
          }}
        />
      )}
    </div>
  );
}
