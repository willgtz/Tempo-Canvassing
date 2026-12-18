// Shared site survey types, labels and colors (client and server).

export type SurveyStatus =
  | "scheduled"
  | "rescheduled"
  | "completed"
  | "not_home"
  | "unable_to_reach"
  | "need_access"
  | "canceled";

export const SURVEY_STATUSES: SurveyStatus[] = [
  "scheduled",
  "rescheduled",
  "completed",
  "not_home",
  "unable_to_reach",
  "need_access",
  "canceled",
];

// Statuses that hold a spot on the tech's calendar.
export const ACTIVE_STATUSES: SurveyStatus[] = ["scheduled", "rescheduled"];

export const STATUS_LABEL: Record<SurveyStatus, string> = {
  scheduled: "Scheduled",
  rescheduled: "Rescheduled",
  completed: "Completed",
  not_home: "Not Home",
  unable_to_reach: "Unable to Reach",
  need_access: "Need Access",
  canceled: "Canceled",
};

// Chip classes, and a solid color for calendar blocks.
export const STATUS_CHIP: Record<SurveyStatus, string> = {
  scheduled: "bg-blue-600/10 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300",
  rescheduled: "bg-indigo-600/10 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300",
  completed: "bg-green-600/10 text-green-700 dark:bg-green-500/20 dark:text-green-300",
  not_home: "bg-amber-500/10 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  unable_to_reach: "bg-orange-500/10 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300",
  need_access: "bg-purple-600/10 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300",
  canceled: "bg-black/10 text-black/50 dark:bg-white/10 dark:text-white/50",
};

export const STATUS_COLOR: Record<SurveyStatus, string> = {
  scheduled: "#2563eb",
  rescheduled: "#4f46e5",
  completed: "#16a34a",
  not_home: "#d97706",
  unable_to_reach: "#ea580c",
  need_access: "#9333ea",
  canceled: "#9ca3af",
};

export type NeedAccessReason = "gate_hoa" | "locked_panel" | "pets" | "attic_access" | "other";

export const NEED_ACCESS_LABEL: Record<NeedAccessReason, string> = {
  gate_hoa: "Gate / HOA",
  locked_panel: "Locked electrical panel",
  pets: "Pets",
  attic_access: "Attic access",
  other: "Other",
};

export type AvailabilityMode = "weekly" | "open_slots" | "template";

export const MODE_LABEL: Record<AvailabilityMode, string> = {
  weekly: "Weekly hours + blocked time",
  open_slots: "Open slots only",
  template: "Fixed daily slot template",
};

export type EmailEvent = "scheduled" | "rescheduled" | "canceled" | "completed" | "disposition";
export const EMAIL_EVENTS: EmailEvent[] = ["scheduled", "rescheduled", "canceled", "completed", "disposition"];
export const EMAIL_EVENT_LABEL: Record<EmailEvent, string> = {
  scheduled: "Scheduled",
  rescheduled: "Rescheduled",
  canceled: "Canceled",
  completed: "Completed",
  disposition: "Disposition (Not Home, Unable to Reach, Need Access)",
};

export type RecipientType = "customer" | "rep" | "tech";
export const RECIPIENT_TYPES: RecipientType[] = ["customer", "rep", "tech"];
export const RECIPIENT_LABEL: Record<RecipientType, string> = { customer: "Customer", rep: "Rep", tech: "Tech" };

export type EmailToggles = Partial<Record<EmailEvent, Partial<Record<RecipientType, boolean>>>>;

export function emailEnabled(toggles: EmailToggles, event: EmailEvent, recipient: RecipientType): boolean {
  return toggles[event]?.[recipient] !== false;
}

export type SiteSurveySettings = {
  availability_mode: AvailabilityMode;
  slot_minutes: number;
  arrival_window_minutes: number;
  booking_horizon_days: number;
  min_lead_days: number;
  email_toggles: EmailToggles;
  preview_test_email: string | null;
};

export type SiteSurvey = {
  id: string;
  appointment_id: string | null;
  technician_id: string;
  scheduled_start: string;
  scheduled_end: string;
  arrival_window_start: string;
  arrival_window_end: string;
  status: SurveyStatus;
  need_access_reason: NeedAccessReason | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  address_line: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  created_by: string;
  created_via: "rep" | "admin" | "tech";
  tech_override: boolean;
  booked_outside_availability: boolean;
  needs_review: string | null;
  suggested_appointment_id: string | null;
  created_at: string;
  updated_at: string;
};

export const SURVEY_COLUMNS =
  "id, appointment_id, technician_id, scheduled_start, scheduled_end, arrival_window_start, arrival_window_end, status, need_access_reason, customer_name, customer_phone, customer_email, address_line, city, state, zip, created_by, created_via, tech_override, booked_outside_availability, needs_review, suggested_appointment_id, created_at, updated_at";

export const NEEDS_REVIEW_LABEL: Record<string, string> = {
  appointment_deleted: "The linked appointment was deleted. Decide whether to keep, relink or cancel this survey.",
  appointment_canceled: "The linked appointment was set to Cancelled. Decide whether to keep or cancel this survey.",
  suggested_link: "A new appointment matches this survey's address. Confirm the link?",
};

export type SurveyNote = {
  id: string;
  author_id: string;
  author_name: string;
  body: string;
  photos: { path: string; url: string | null }[];
  created_at: string;
};

export type SurveyEvent = {
  id: string;
  actor_name: string | null;
  event_type: string;
  details: Record<string, unknown>;
  created_at: string;
};

export type SurveyEmailLogRow = {
  id: string;
  event: string;
  recipient_type: RecipientType;
  recipient_email: string | null;
  status: "sent" | "failed" | "skipped";
  reason: string | null;
  created_at: string;
};

// What the viewer may do, worked out on the server.
export type SurveyViewerKind = "rep" | "admin" | "tech";

export type SurveyDetail = {
  survey: SiteSurvey;
  technicianName: string | null;
  closerName: string | null;
  appointmentScheduledAt: string | null;
  notes: SurveyNote[];
  events: SurveyEvent[];
  emailLog: SurveyEmailLogRow[];
  conflict: boolean;
  overlaps: boolean;
  viewer: SurveyViewerKind;
  canReschedule: boolean;
  canCancel: boolean;
  canManage: boolean;
};

export type Slot = { start: string; end: string };
