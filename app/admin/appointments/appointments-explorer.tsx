"use client";

import { useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AppointmentDetailPanel } from "./appointment-detail-panel";
import { AppointmentsCalendar } from "./appointments-calendar";
import { AppointmentFilterSheet, useAppointmentFilters } from "./appointment-filters";
import { AddManualAppointmentModal } from "./add-manual-appointment-modal";
import { cn } from "@/components/ui/cn";
import { csvRow, downloadCsv } from "@/lib/csv";
import type {
  ActiveProfile,
  Appointment,
  AppointmentAssignment,
  AppointmentLead,
  AppointmentNote,
  AppointmentStatus,
} from "./types";
import type { AppointmentFormField } from "@/app/leads/types";
import type { Hic, HicFinancingType } from "@/app/appointments/send-hic/types";

// Grouped-by-status list, same idea as iOS's AppointmentsListView (List
// mode) — one section per status, ordered by each status's own sort_order.
export function AppointmentsExplorer({
  initialAppointments,
  statuses,
  formFields,
  leads,
  initialAssignments,
  initialNotes,
  activeProfiles,
  sectionOrder,
  currentUserId,
  hicFinancingTypes,
  initialHics,
}: {
  // Unused since the toolbar moved into the calendar; kept for callers.
  title?: string;
  initialAppointments: Appointment[];
  statuses: AppointmentStatus[];
  formFields: AppointmentFormField[];
  leads: AppointmentLead[];
  initialAssignments: AppointmentAssignment[];
  initialNotes: AppointmentNote[];
  activeProfiles: ActiveProfile[];
  sectionOrder: string[];
  currentUserId: string;
  hicFinancingTypes: HicFinancingType[];
  initialHics: Hic[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [appointments, setAppointments] = useState(initialAppointments);
  const [assignments, setAssignments] = useState(initialAssignments);
  const [notes, setNotes] = useState(initialNotes);
  const [hics, setHics] = useState(initialHics);
  const [leadsState, setLeadsState] = useState(leads);
  const [isRefreshing, startRefresh] = useTransition();
  // Supports deep-linking from a notification ("View appointment") via
  // /admin/appointments?appointment=<id> — see notifications-list.tsx.
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get("appointment"));
  const [collapsedStatusIds, setCollapsedStatusIds] = useState<Set<string>>(new Set());
  const [showFilters, setShowFilters] = useState(false);
  const [showAddAppointment, setShowAddAppointment] = useState(false);

  // router.refresh() re-runs page.tsx's server-side fetch and passes fresh
  // props down, but doesn't remount this component — its useState wouldn't
  // pick up the new data on its own without adjusting it here. This is
  // React's recommended "adjust state during render" idiom for exactly this
  // case (https://react.dev/learn/you-might-not-need-an-effect) rather than
  // a useEffect, which the lint config here specifically flags — doing it
  // in an effect would mean an extra unnecessary render each time.
  // (statuses/formFields/activeProfiles are read straight from props
  // elsewhere below, so they don't need this.)
  const [prevInitialAppointments, setPrevInitialAppointments] = useState(initialAppointments);
  if (initialAppointments !== prevInitialAppointments) {
    setPrevInitialAppointments(initialAppointments);
    setAppointments(initialAppointments);
  }
  const [prevInitialAssignments, setPrevInitialAssignments] = useState(initialAssignments);
  if (initialAssignments !== prevInitialAssignments) {
    setPrevInitialAssignments(initialAssignments);
    setAssignments(initialAssignments);
  }
  const [prevInitialNotes, setPrevInitialNotes] = useState(initialNotes);
  if (initialNotes !== prevInitialNotes) {
    setPrevInitialNotes(initialNotes);
    setNotes(initialNotes);
  }
  const [prevInitialHics, setPrevInitialHics] = useState(initialHics);
  if (initialHics !== prevInitialHics) {
    setPrevInitialHics(initialHics);
    setHics(initialHics);
  }
  const [prevLeads, setPrevLeads] = useState(leads);
  if (leads !== prevLeads) {
    setPrevLeads(leads);
    setLeadsState(leads);
  }

  const leadById = new Map(leadsState.map((l) => [l.id, l]));

  const f = useAppointmentFilters(appointments, assignments, leadById);
  const visibleAppointments = f.visible;

  const groupedByStatus = statuses
    .map((status) => ({
      status,
      appointments: visibleAppointments
        .filter((a) => a.status_id === status.id)
        .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at)),
    }))
    .filter((g) => g.appointments.length > 0);

  // Exports exactly what List view shows — the filtered set (or everything
  // when no search/filter is active), in the same status-grouped order.
  // Collapsed groups are still included; collapsing is just display.
  // Built client-side from already-loaded state, so it also reflects any
  // edits made in the detail panel since the page loaded.
  function exportVisibleCsv() {
    const headers = [
      "Lead Name",
      "Phone",
      "Address",
      "City",
      "State",
      "Zip",
      "Scheduled At",
      "Status",
      "Opener(s)",
      "Closer(s)",
    ];
    const namesFor = (appointmentId: string, role: "opener" | "closer") =>
      assignments
        .filter((x) => x.appointment_id === appointmentId && x.role === role)
        .map((x) => x.full_name)
        .join("; ");
    const rows = groupedByStatus.flatMap((group) =>
      group.appointments.map((a) => {
        const lead = leadById.get(a.lead_id);
        return csvRow([
          [lead?.first_name, lead?.last_name].filter(Boolean).join(" "),
          lead?.phone ?? "",
          lead?.address_line ?? "",
          lead?.city ?? "",
          lead?.state ?? "",
          lead?.zipcode ?? "",
          new Date(a.scheduled_at).toLocaleString(),
          group.status.name,
          namesFor(a.id, "opener"),
          namesFor(a.id, "closer"),
        ]);
      })
    );
    const today = new Date().toLocaleDateString("en-CA");
    downloadCsv(
      [csvRow(headers), ...rows].join("\n") + "\n",
      `appointments-${f.hasAnyFilter ? "filtered-" : ""}${today}.csv`
    );
  }

  function toggleCollapsed(statusId: string) {
    setCollapsedStatusIds((prev) => {
      const next = new Set(prev);
      if (next.has(statusId)) next.delete(statusId);
      else next.add(statusId);
      return next;
    });
  }

  const selected = appointments.find((a) => a.id === selectedId) ?? null;
  return (
    // flex-1 + min-h-0 (not h-full) so this genuinely participates in the
    // flex-grow chain from admin/appointments/layout.tsx + page.tsx
    // instead of relying on percentage height. The calendar/list content
    // area below is the only flex-1 child inside this column — everything
    // else (mobile bar, desktop filter row/card) is shrink-0 chrome, so
    // it never grows past its own content and the calendar gets whatever
    // space is actually left.
    <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", selected && "duo-side-content")}>
      {appointments.length === 0 ? (
        <p className="text-sm italic text-black/50 dark:text-white/50">No appointments yet.</p>
      ) : (
        <AppointmentsCalendar
          appointments={visibleAppointments}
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
            visibleAppointments.length === 0 ? (
              <p className="py-2 text-sm italic text-black/50 dark:text-white/50">No appointments match your search/filters.</p>
            ) : (
        <div className="space-y-4 pb-2">
          {groupedByStatus.map((group) => {
            const isCollapsed = collapsedStatusIds.has(group.status.id);
            return (
              <div key={group.status.id}>
                <button
                  onClick={() => toggleCollapsed(group.status.id)}
                  className="mb-2 flex w-full items-center gap-2 text-sm font-medium"
                >
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: group.status.color }}
                  />
                  {group.status.name}
                  <span className="text-black/40 dark:text-white/40">({group.appointments.length})</span>
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    className={`ml-auto h-3.5 w-3.5 transition-transform ${isCollapsed ? "-rotate-90" : ""}`}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25 12 15.75 4.5 8.25" />
                  </svg>
                </button>
                {!isCollapsed && (
                  <div className="overflow-x-auto rounded-xl border border-black/10 dark:border-white/10">
                    <table className="w-full min-w-[640px] text-left text-sm">
                      <thead className="bg-black/5 dark:bg-white/5">
                        <tr>
                          <th className="px-3 py-2 font-medium">Lead</th>
                          <th className="px-3 py-2 font-medium">Address</th>
                          <th className="px-3 py-2 font-medium">Date &amp; Time</th>
                          <th className="px-3 py-2 font-medium">Closer</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.appointments.map((a) => {
                          const lead = leadById.get(a.lead_id);
                          const closerNames = assignments
                            .filter((x) => x.appointment_id === a.id && x.role === "closer")
                            .map((x) => x.full_name)
                            .join(", ");
                          return (
                            <tr
                              key={a.id}
                              onClick={() => setSelectedId(a.id)}
                              className="cursor-pointer border-t border-black/5 hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5"
                            >
                              <td className="px-3 py-2">
                                {[lead?.first_name, lead?.last_name].filter(Boolean).join(" ") || "Unknown"}
                              </td>
                              <td className="px-3 py-2 text-black/70 dark:text-white/70">
                                {lead?.address_line ?? "—"}
                              </td>
                              <td className="px-3 py-2">{new Date(a.scheduled_at).toLocaleString()}</td>
                              <td className="px-3 py-2">{closerNames || "Unassigned"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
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
          onExport={exportVisibleCsv}
          exportCount={visibleAppointments.length}
        />
      )}

      {selected && (
        <AppointmentDetailPanel
          key={selected.id}
          appointment={selected}
          lead={leadById.get(selected.lead_id) ?? null}
          statuses={statuses}
          formFields={formFields}
          assignments={assignments.filter((x) => x.appointment_id === selected.id)}
          notes={notes.filter((x) => x.appointment_id === selected.id)}
          activeProfiles={activeProfiles}
          sectionOrder={sectionOrder}
          currentUserId={currentUserId}
          hicFinancingTypes={hicFinancingTypes}
          hics={hics.filter((h) => h.appointment_id === selected.id)}
          onClose={() => setSelectedId(null)}
          onAppointmentUpdated={(updated) => {
            setAppointments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
          }}
          onAssignmentsUpdated={(newAssignments) => {
            setAssignments((prev) => [
              ...prev.filter((x) => x.appointment_id !== selected.id),
              ...newAssignments,
            ]);
          }}
          onNoteAdded={(note) => {
            setNotes((prev) => [note, ...prev]);
          }}
          onNoteUpdated={(updatedNote) => {
            setNotes((prev) => prev.map((n) => (n.id === updatedNote.id ? updatedNote : n)));
          }}
          onLeadNameUpdated={(leadId, firstName, lastName) => {
            setLeadsState((prev) =>
              prev.map((l) => (l.id === leadId ? { ...l, first_name: firstName, last_name: lastName } : l))
            );
          }}
          onDeleted={(id) => {
            setAppointments((prev) => prev.filter((a) => a.id !== id));
            setSelectedId(null);
          }}
          onHicChanged={(hic) =>
            setHics((prev) => (prev.some((h) => h.id === hic.id) ? prev.map((h) => (h.id === hic.id ? hic : h)) : [hic, ...prev]))
          }
        />
      )}

      {showAddAppointment && (
        <AddManualAppointmentModal
          formFields={formFields}
          onClose={() => setShowAddAppointment(false)}
          onCreated={(appointment, lead) => {
            setAppointments((prev) => [...prev, appointment]);
            setLeadsState((prev) => [...prev, lead]);
            setShowAddAppointment(false);
          }}
        />
      )}
    </div>
  );
}
