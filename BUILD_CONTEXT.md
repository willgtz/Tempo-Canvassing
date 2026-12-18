# Fenix (web) — build context

Notes on features whose rules aren't obvious from the code alone. The
iOS/Android folders have their own (older) BUILD_CONTEXT files; those apps
aren't maintained.

## Site surveys (Dec 2026)

Closers, admins and a site survey technician share one survey schedule.

**Who sees what** (RLS, `scripts/migrations/2026-12-17-site-surveys-2-tables.sql`)
- **Closer (rep or team lead):** sees surveys on appointments where they're the
  *closer*. Openers don't see them. If the closer is reassigned, visibility
  follows automatically, since it's checked live against `appointment_assignments`.
  They get the survey calendar read-only (only their surveys, no + New, no
  blocking, no Unlinked/Needs review). They can book from the appointment and
  **reschedule** (same rules as booking), but **only the tech or an admin can
  cancel** (`cancelSurvey` and `canCancel` check this).
- **Admin / super admin:** sees every survey and the full calendar. Manages
  settings and any tech's availability.
- **Site survey tech** (`user_role` = `site_survey_tech`): sees every survey and
  manages their own availability. Nothing else:
  - `lib/auth/session.ts` sends them back to `/site-surveys` from any other page.
  - `proxy.ts` forwards the path in an `x-pathname` header so session.ts can
    check it.
  - RLS already keeps leads, appointments and HICs from them. Restrictive
    insert policies close `leads`, `lead_notes`, `lead_history`,
    `appointments`, `appointment_history` and `hics`.
- The survey tables are **read-only through RLS**. Every write goes through a
  server action (`app/site-surveys/actions.ts`,
  `app/site-surveys/availability/actions.ts`,
  `app/site-surveys/settings/actions.ts`) using the service role, after the
  action checks the role and the booking rules.

**Booking rules**
- A closer can only schedule once the appointment has a **signed** HIC. The
  customer email, phone and install address come from the newest signed HIC
  (`signedHic` in `lib/site-surveys/server.ts`).
- Reps book only open slots. Admins can override availability with a warning.
  **Neither can book same-day**: the earliest is `min_lead_days` (at least 1)
  from today, and the latest is `booking_horizon_days` out.
- The tech can book any date and time. Overlaps need a confirm.
  `tech_override` is set when the tech books outside availability or over
  another survey.
- **No double-booking:** the `site_surveys_no_overlap` exclusion constraint
  (per technician, active statuses, ignoring `tech_override` rows). A losing
  race gets "That slot was just taken" with fresh slots.
- A unique index allows one non-canceled survey per appointment.
  `idempotency_key` makes retries on bad signal safe.
- Slots are `slot_minutes` long (default 60). Customers are shown an arrival
  window of `arrival_window_minutes` (default 120) starting at the slot.
  Times are LA, stored in UTC (`lib/site-surveys/time.ts`).

**Availability** (`lib/site-surveys/availability.ts`, pure and unit-tested)
- An admin picks the mode in Survey Settings: `weekly` (hours minus blocks),
  `open_slots`, or `template` (weekday start times with per-date on/off).
- `computeOpenSlots` is the only slot calculator. Every booking UI gets slots
  from `getBookingOptions`.
- Switching modes never touches booked surveys. A booked survey that no longer
  fits (time blocked or hours shortened) shows as **Conflict** (`isConflict`),
  unless it was deliberately booked outside availability.

**Address matching**
- SQL `normalize_address` / `address_street_key`.
- `site_survey_address_matches` (tech and admin only) compares the lead
  address and the HIC install address: exact = street, unit and ZIP;
  possible = street only.
- A new appointment matching an unlinked survey sets `needs_review =
  'suggested_link'` for confirmation; it never links automatically.
- Deleting an appointment keeps the survey, flagged `appointment_deleted`.
  Setting an appointment to Cancelled flags its survey `appointment_canceled`.

**Emails** (`lib/site-surveys/email.ts`)
- Rendered in Next.js and sent by the `send-site-survey-email` Edge Function
  (Resend, same secrets as `send-hic-email`). Sent with `after()`, so a failed
  email never blocks a booking.
- Every attempt is logged in `site_survey_email_log` as sent, failed or
  skipped, with a reason.
- Admins can toggle each event and recipient in settings.
- **Preview deployments** (`VERCEL_ENV !== "production"`) send everything to
  `site_survey_settings.preview_test_email`, or skip when it's empty.
- Customer emails never include notes.

**Calendar views:** Day (list by default, or the hour timeline), Week, Month,
and List (all upcoming). One status at a time can be filtered, and search covers
every survey. The New Survey sheet lists "ready to schedule" appointments: a
signed HIC on or after `READY_SINCE_DATE` (2026-12-18, launch; older deals were
already surveyed) and no live survey.

**Other**
- Photos are stored in the private `site-survey-photos` bucket, shown through
  signed URLs, and shrunk on the phone before upload.
- Realtime is on for `site_surveys`, `site_survey_notes` and
  `site_survey_email_log`. Screens also refresh when the app regains focus.
- Tests: `lib/site-surveys/availability.test.ts`,
  `scripts/tests/site-surveys.sql` (rolls back), and the manual
  `docs/site-surveys-test-script.md`.
