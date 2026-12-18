"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/components/ui/cn";
import type { Appointment, AppointmentAssignment, AppointmentLead, AppointmentStatus } from "./types";

// Search + filter state shared by the admin and rep Appointments pages, so
// both filter exactly the same way. Empty selectedStatusIds means "show
// all" (same convention as the iOS AppointmentsScreen filter).
export function useAppointmentFilters(
  appointments: Appointment[],
  assignments: AppointmentAssignment[],
  leadById: Map<string, AppointmentLead>
) {
  const [searchText, setSearchText] = useState("");
  const [selectedStatusIds, setSelectedStatusIds] = useState<Set<string>>(new Set());
  const [scheduledFrom, setScheduledFrom] = useState("");
  const [scheduledTo, setScheduledTo] = useState("");
  const [selectedCloserId, setSelectedCloserId] = useState("");

  // Deduped closer list, derived from the loaded assignments.
  const closers = useMemo(
    () =>
      Array.from(new Map(assignments.filter((a) => a.role === "closer").map((a) => [a.user_id, a.full_name])).entries())
        .map(([userId, fullName]) => ({ userId, fullName }))
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [assignments]
  );

  const query = searchText.trim().toLowerCase();
  const visible = useMemo(() => {
    const fromDate = scheduledFrom ? new Date(scheduledFrom) : null;
    const toDate = scheduledTo ? new Date(scheduledTo) : null;
    return appointments.filter((a) => {
      if (selectedStatusIds.size > 0 && !selectedStatusIds.has(a.status_id)) return false;
      const scheduledAt = new Date(a.scheduled_at);
      if (fromDate && scheduledAt < fromDate) return false;
      if (toDate && scheduledAt > toDate) return false;
      if (
        selectedCloserId &&
        !assignments.some((x) => x.appointment_id === a.id && x.role === "closer" && x.user_id === selectedCloserId)
      ) {
        return false;
      }
      if (query) {
        const lead = leadById.get(a.lead_id);
        const haystack = `${lead?.first_name ?? ""} ${lead?.last_name ?? ""} ${lead?.address_line ?? ""} ${lead?.city ?? ""} ${lead?.phone ?? ""}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [appointments, assignments, leadById, selectedStatusIds, scheduledFrom, scheduledTo, selectedCloserId, query]);

  const activeFilterCount =
    (selectedStatusIds.size > 0 ? 1 : 0) + (scheduledFrom ? 1 : 0) + (scheduledTo ? 1 : 0) + (selectedCloserId ? 1 : 0);

  return {
    searchText,
    setSearchText,
    selectedStatusIds,
    setSelectedStatusIds,
    toggleStatus: (statusId: string) =>
      setSelectedStatusIds((prev) => {
        const next = new Set(prev);
        if (next.has(statusId)) next.delete(statusId);
        else next.add(statusId);
        return next;
      }),
    scheduledFrom,
    setScheduledFrom,
    scheduledTo,
    setScheduledTo,
    selectedCloserId,
    setSelectedCloserId,
    closers,
    visible,
    activeFilterCount,
    hasAnyFilter: activeFilterCount > 0 || searchText.length > 0,
    clearAll: () => {
      setSearchText("");
      setSelectedStatusIds(new Set());
      setScheduledFrom("");
      setScheduledTo("");
      setSelectedCloserId("");
    },
  };
}

export type AppointmentFilters = ReturnType<typeof useAppointmentFilters>;

// The filter sheet behind the funnel button: statuses (several at once),
// From/To dates, closer, plus Refresh and (admins) Export CSV.
export function AppointmentFilterSheet({
  f,
  statuses,
  onClose,
  onRefresh,
  isRefreshing,
  onExport,
  exportCount,
}: {
  f: AppointmentFilters;
  statuses: AppointmentStatus[];
  onClose: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onExport?: () => void;
  exportCount?: number;
}) {
  return (
    <>
      <div className="duo-side-backdrop fixed inset-0 z-30 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div className="duo-side-panel fixed inset-x-0 bottom-0 z-40 max-h-[80vh] space-y-4 overflow-y-auto rounded-t-2xl border-t border-black/10 bg-white/90 p-5 backdrop-blur-xl sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-full sm:max-w-md sm:rounded-2xl sm:border dark:border-white/10 dark:bg-neutral-950/90">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Filters</h2>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium">Status</label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => f.setSelectedStatusIds(new Set())}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                f.selectedStatusIds.size === 0
                  ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                  : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
              )}
            >
              All
            </button>
            {statuses.map((status) => (
              <button
                key={status.id}
                onClick={() => f.toggleStatus(status.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  f.selectedStatusIds.has(status.id)
                    ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                    : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
                )}
              >
                <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: status.color }} />
                {status.name}
              </button>
            ))}
          </div>
        </div>

        {/* Stacked on phones: native date inputs can't be reliably squeezed
            into half a narrow screen. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <label className="text-xs font-medium">From</label>
            <Input type="date" value={f.scheduledFrom} onChange={(e) => f.setScheduledFrom(e.target.value)} className="block w-full" />
          </div>
          <div className="min-w-0 space-y-1">
            <label className="text-xs font-medium">To</label>
            <Input type="date" value={f.scheduledTo} onChange={(e) => f.setScheduledTo(e.target.value)} className="block w-full" />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium">Closer</label>
          <Select value={f.selectedCloserId} onChange={(e) => f.setSelectedCloserId(e.target.value)} className="block w-full">
            <option value="">All</option>
            {f.closers.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.fullName}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-black/10 pt-4 dark:border-white/10">
          <Button type="button" variant="secondary" onClick={onRefresh} disabled={isRefreshing} className="flex-1">
            {isRefreshing ? "Refreshing…" : "Refresh"}
          </Button>
          {onExport && (
            <Button type="button" variant="secondary" onClick={onExport} disabled={!exportCount} className="flex-1">
              Export CSV{exportCount ? ` (${exportCount})` : ""}
            </Button>
          )}
          {f.hasAnyFilter && (
            <Button type="button" variant="secondary" onClick={f.clearAll} className="flex-1">
              Clear Filters
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
