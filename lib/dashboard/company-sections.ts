// Every section of the admin (company) dashboard. Admins see all of
// them; a team lead sees only the ones an admin checked for them
// (company_dashboard_access.sections) on a read-only "Company" tab.
export type DashboardSectionGroup = "Leads" | "Door knocks" | "Appointments";

export const DASHBOARD_SECTIONS: { id: string; label: string; group: DashboardSectionGroup }[] = [
  { id: "total", label: "Total leads", group: "Leads" },
  { id: "last7", label: "Created in last 7 days", group: "Leads" },
  { id: "last30", label: "Created in last 30 days", group: "Leads" },
  { id: "activeReps", label: "Active reps", group: "Leads" },
  { id: "withoutLocation", label: "Leads without a location", group: "Leads" },
  { id: "manual", label: "Manually entered leads", group: "Leads" },
  { id: "orphanZips", label: "Zips with no rep assigned", group: "Leads" },
  { id: "neverKnocked", label: "Leads never knocked (no disposition, no notes)", group: "Leads" },
  { id: "neverKnockedByZip", label: "Never-knocked leads by zip", group: "Leads" },
  { id: "avgTimeToFirstKnock", label: "Average time to first knock", group: "Leads" },
  { id: "trend", label: "Leads created — 30-day trend", group: "Leads" },
  { id: "dispositionMixByRep", label: "Disposition mix by rep (last 30 days)", group: "Leads" },
  { id: "callbackFollowThrough", label: "Callback follow-through rate", group: "Leads" },
  { id: "disposition", label: "Leads by disposition", group: "Leads" },
  { id: "byRep", label: "Leads by rep", group: "Leads" },
  { id: "zip", label: "Leads by zip", group: "Leads" },
  { id: "doorsKnockedToday", label: "Doors knocked by rep (pick a day)", group: "Door knocks" },
  { id: "doorsKnocked", label: "Doors knocked by rep (by month)", group: "Door knocks" },
  { id: "doorsKnockedRange", label: "Doors knocked by rep (custom range)", group: "Door knocks" },
  { id: "doorKnockGoals", label: "Door-knock goals by rep", group: "Door knocks" },
  { id: "totalAppts", label: "Total appointments", group: "Appointments" },
  { id: "stuckAssigned", label: "Appointments stuck in Assigned (no closer notes)", group: "Appointments" },
  { id: "apptsByOpener", label: "Appointments by opener", group: "Appointments" },
  { id: "apptsByCloser", label: "Appointments by closer (outcome breakdown)", group: "Appointments" },
  { id: "apptStatusBreakdown", label: "Appointment status breakdown (company %)", group: "Appointments" },
  { id: "openerConversion", label: "Opener → closer conversion", group: "Appointments" },
  { id: "staleAppts", label: "Stale appointments (past due, still Assigned)", group: "Appointments" },
  { id: "knocksToApptRate", label: "Knocks → appointment rate", group: "Appointments" },
];

export const DASHBOARD_SECTION_IDS = new Set(DASHBOARD_SECTIONS.map((s) => s.id));

// Which raw data each section needs, so a team lead's page only ever
// loads (and sends to their browser) data for sections they were given.
const NEEDS = {
  leads: [
    "total", "last7", "last30", "withoutLocation", "manual", "orphanZips", "neverKnocked",
    "neverKnockedByZip", "avgTimeToFirstKnock", "trend", "disposition", "byRep", "zip",
  ],
  teamZips: ["orphanZips", "byRep"],
  dispositionHistory: ["neverKnocked", "neverKnockedByZip", "avgTimeToFirstKnock", "dispositionMixByRep", "callbackFollowThrough"],
  leadNotes: ["neverKnocked", "neverKnockedByZip", "avgTimeToFirstKnock", "callbackFollowThrough"],
  appointments: [
    "totalAppts", "stuckAssigned", "apptsByOpener", "apptsByCloser", "apptStatusBreakdown",
    "openerConversion", "staleAppts", "knocksToApptRate", "callbackFollowThrough",
  ],
  appointmentAssignments: [
    "totalAppts", "stuckAssigned", "apptsByOpener", "apptsByCloser", "apptStatusBreakdown",
    "openerConversion", "staleAppts", "knocksToApptRate",
  ],
  appointmentNotes: ["stuckAssigned"],
  staleLeadNames: ["staleAppts"],
  doorKnockMonth: ["doorsKnocked"],
  doorKnockToday: ["doorsKnockedToday"],
  doorKnockGoals: ["doorKnockGoals"],
} as const;

export type DashboardDataset = keyof typeof NEEDS;

export function needsDataset(sections: Set<string>, dataset: DashboardDataset): boolean {
  return NEEDS[dataset].some((id) => sections.has(id));
}
