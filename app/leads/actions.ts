"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth/session";
import { getAdminSession, getTeamLeadSession } from "@/lib/auth/admin";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { geocodeAddress } from "@/lib/geocode/google";
import type { Lead } from "./types";
import type { SpecialLeadDetails } from "@/lib/special-lists";

// Actions used while canvassing don't call revalidatePath("/leads"): the
// leads page updates its own state from the result, and revalidating
// re-renders the whole page into the response — every lead the rep can
// see, thousands of rows — making each save slow on a phone.

export type UpdateDispositionResult = { ok: true } | { ok: false; error: string };

// Any authenticated user who can currently see the lead can change its
// disposition (BUILD_CONTEXT: reps can change disposition, not just
// admins) — leads_update RLS (is_admin OR zipcode in visible_zipcodes)
// is what actually enforces that, this just gives a clean error instead
// of a silent no-op update.
export async function updateLeadDisposition(
  leadId: string,
  dispositionId: string | null,
  // Optional door-knock location capture — purely advisory input. The DB
  // trigger (compute_door_knock_verification_history, schema.sql) is the
  // real system of record: it always recomputes verified/distance_ft
  // itself server-side from these coordinates, ignoring anything else a
  // client might claim, so there's no way to spoof a verified knock by
  // passing fake values here.
  eventLat?: number,
  eventLng?: number
): Promise<UpdateDispositionResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();

  const { data: currentLead, error: leadError } = await supabase
    .from("leads")
    .select("disposition_id")
    .eq("id", leadId)
    .single();

  if (leadError || !currentLead) {
    return { ok: false, error: leadError?.message ?? "Lead not found." };
  }

  if (currentLead.disposition_id === dispositionId) {
    return { ok: true };
  }

  const idsToLookUp = [currentLead.disposition_id, dispositionId].filter(
    (id): id is string => id !== null
  );

  const { data: dispositionRows } = idsToLookUp.length
    ? await supabase.from("dispositions").select("id, name").in("id", idsToLookUp)
    : { data: [] as { id: string; name: string }[] };

  const nameById = new Map((dispositionRows ?? []).map((d) => [d.id, d.name]));
  const oldValue = currentLead.disposition_id
    ? (nameById.get(currentLead.disposition_id) ?? "Unknown")
    : "None";
  const newValue = dispositionId ? (nameById.get(dispositionId) ?? "Unknown") : "None";

  const { error: updateError } = await supabase
    .from("leads")
    .update({ disposition_id: dispositionId, updated_at: new Date().toISOString() })
    .eq("id", leadId);

  if (updateError) {
    return { ok: false, error: updateError.message };
  }

  // This is also the event log a future "doors knocked" dashboard metric
  // (BUILD_CONTEXT Phase 8) would read from — one row per disposition
  // change, attributed to the rep and timestamped. Not building the
  // dashboard itself yet, just noting the data's already here for it.
  const { error: historyError } = await supabase.from("lead_history").insert({
    lead_id: leadId,
    user_id: session.userId,
    field_changed: "disposition",
    old_value: oldValue,
    new_value: newValue,
    event_lat: eventLat ?? null,
    event_lng: eventLng ?? null,
  });

  if (historyError) {
    // The disposition change itself already succeeded — say so, rather
    // than implying the whole operation failed.
    return { ok: false, error: `Saved, but failed to record history: ${historyError.message}` };
  }

  return { ok: true };
}

export type UpdateLeadLocationResult = { ok: true } | { ok: false; error: string };

// "Fix Location" from the lead detail panel — same leads_update RLS
// (admin OR anyone who can already edit the lead) as updateLeadDisposition
// above, no new permission tier. geocode_precision becomes "MANUAL" so
// this position is flagged as human-verified rather than a geocoder
// guess, and a lead_history row records the correction (old coords ->
// new) the same way a disposition change already does — this directly
// feeds the door-knock verification trigger (compute_door_knock_
// verification_history/_notes, schema.sql), which always reads the
// lead's CURRENT lat/lng fresh at knock time, so every future knock on
// this lead is measured against the corrected point immediately.
export async function updateLeadLocation(
  leadId: string,
  lat: number,
  lng: number
): Promise<UpdateLeadLocationResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();

  const { data: currentLead, error: leadError } = await supabase
    .from("leads")
    .select("lat, lng")
    .eq("id", leadId)
    .single();

  if (leadError || !currentLead) {
    return { ok: false, error: leadError?.message ?? "Lead not found." };
  }

  const { error: updateError } = await supabase
    .from("leads")
    .update({ lat, lng, geocode_precision: "MANUAL", updated_at: new Date().toISOString() })
    .eq("id", leadId);

  if (updateError) {
    return { ok: false, error: updateError.message };
  }

  const oldValue =
    currentLead.lat != null && currentLead.lng != null
      ? `${currentLead.lat},${currentLead.lng}`
      : "None";

  const { error: historyError } = await supabase.from("lead_history").insert({
    lead_id: leadId,
    user_id: session.userId,
    field_changed: "location",
    old_value: oldValue,
    new_value: `${lat},${lng}`,
  });

  if (historyError) {
    return { ok: false, error: `Saved, but failed to record history: ${historyError.message}` };
  }

  return { ok: true };
}

export type UpdatePriorSaleDateResult = { ok: true } | { ok: false; error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Admin-only: prior_sale_date comes from CSV import (public record data,
// not something reps should be editing) but the source data isn't always
// clean, so an admin needs a way to set/fix it by hand.
export async function updateLeadPriorSaleDate(
  leadId: string,
  priorSaleDate: string | null
): Promise<UpdatePriorSaleDateResult> {
  const session = await getAdminSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  if (priorSaleDate !== null && !DATE_RE.test(priorSaleDate)) {
    return { ok: false, error: "Invalid date." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("leads")
    .update({ prior_sale_date: priorSaleDate, updated_at: new Date().toISOString() })
    .eq("id", leadId);

  if (error) {
    return { ok: false, error: error.message };
  }

  return { ok: true };
}

export type LeadVisibilityEntry = { userId: string; fullName: string; reasons: string[] };
export type GetLeadVisibilityResult =
  | { ok: true; visibility: LeadVisibilityEntry[] }
  | { ok: false; error: string };

// Admin-only: the inverse of leads_select's own OR-logic — who can see
// this lead, and through which rule (admin/zip/manual entry/teammate of
// the entering rep/appointment assignment). lead_visibility (schema.sql)
// has its own inline is_admin() check — this is just a clean UI gate/
// error instead of letting a non-admin's call fail with a raw exception.
export async function getLeadVisibility(leadId: string): Promise<GetLeadVisibilityResult> {
  const session = await getAdminSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("lead_visibility", { p_lead_id: leadId });
  if (error) return { ok: false, error: error.message };

  return {
    ok: true,
    visibility: (data ?? []).map((row: { user_id: string; full_name: string; reasons: string[] }) => ({
      userId: row.user_id,
      fullName: row.full_name,
      reasons: row.reasons,
    })),
  };
}

export type UpdateLeadNameResult = { ok: true } | { ok: false; error: string };

// Any rep who can currently see the lead can correct its name — a CSV
// import or a quick door-knock note often leaves a placeholder/misspelled
// name, and there's no reason only admins should be able to fix that.
// Reuses update_lead_name_for_appointment (schema.sql) rather than a
// plain RLS-scoped update — it's the same security-definer function
// SetAppointmentModal's name-edit-on-submit already uses, and its
// authorization check is exactly the general "can this user touch this
// lead" rule (admin, visible zip, own manual entry, or assigned to an
// appointment on it), not something appointment-submission-specific.
export async function updateLeadName(
  leadId: string,
  firstName: string | null,
  lastName: string | null
): Promise<UpdateLeadNameResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_lead_name_for_appointment", {
    p_lead_id: leadId,
    p_first_name: firstName,
    p_last_name: lastName,
  });

  if (error) {
    return { ok: false, error: error.message };
  }

  return { ok: true };
}

export type AddManualLeadInput = {
  firstName: string | null;
  lastName: string | null;
  addressLine: string;
  city: string | null;
  state: string | null;
  zipcode: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  dispositionId: string | null;
  // Best-effort door-knock location capture — same "soft check" as
  // updateLeadDisposition: the lead always saves either way, this only
  // affects whether it counts toward the rep's verified door-knock
  // count. The DB trigger (compute_door_knock_verification_history,
  // schema.sql) is what actually recomputes verified/distance_ft from
  // these coordinates against the lead's own just-geocoded lat/lng.
  eventLat?: number;
  eventLng?: number;
  // Set when this lead was created by dropping a pin on the map (see
  // leads-map.tsx's new-pin mode) — the dropped point IS the lead's
  // location, full stop. Geocoding is skipped entirely in that case, so
  // editing the address text afterward (e.g. a new build Google hasn't
  // indexed yet) never moves it. geocode_precision becomes "MANUAL"
  // rather than one of Google's own precision codes, signaling this was
  // human-placed, not a geocoder guess.
  lockedLat?: number;
  lockedLng?: number;
};

export type AddManualLeadResult = { ok: true; lead: Lead } | { ok: false; error: string };

const ZIP_RE = /^\d{5}$/;

// Cold-knock entry: any authenticated user can add one, in ANY zip
// (not just their assigned ones) — leads_insert_manual RLS is what
// actually allows this, as long as is_manual/entered_by are set correctly.
// Geocoded synchronously (unlike the bulk CSV background job) since it's
// just one address — the wait is a single API call, not worth a progress
// bar for.
export async function addManualLead(input: AddManualLeadInput): Promise<AddManualLeadResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const addressLine = input.addressLine.trim();
  const zipcode = input.zipcode.trim();
  if (!addressLine) return { ok: false, error: "Address is required." };
  if (!ZIP_RE.test(zipcode)) return { ok: false, error: "Zip must be exactly 5 digits." };

  const city = input.city?.trim() || null;
  const state = input.state?.trim() || null;

  let lat: number | null = null;
  let lng: number | null = null;
  let precision: string | null = null;
  if (input.lockedLat != null && input.lockedLng != null) {
    lat = input.lockedLat;
    lng = input.lockedLng;
    precision = "MANUAL";
  } else {
    try {
      const fullAddress = [addressLine, city, [state, zipcode].filter(Boolean).join(" ")]
        .filter(Boolean)
        .join(", ");
      const result = await geocodeAddress(fullAddress);
      lat = result.lat;
      lng = result.lng;
      precision = result.precision;
    } catch {
      // Same fallback as bulk upload — insert with no coordinates rather
      // than blocking the rep from logging the door.
    }
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("leads")
    .insert({
      first_name: input.firstName?.trim() || null,
      last_name: input.lastName?.trim() || null,
      address_line: addressLine,
      city,
      state,
      zipcode,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      lat,
      lng,
      geocode_precision: precision,
      geocoded_at: new Date().toISOString(),
      is_manual: true,
      entered_by: session.userId,
      disposition_id: input.dispositionId,
    })
    .select(
      "id, first_name, last_name, address_line, city, state, zipcode, phone, lat, lng, geocode_precision, disposition_id, prior_sale_date, is_manual, entered_by, special_list_id, created_at, updated_at"
    )
    .single();

  if (error || !data) {
    return { ok: false, error: error?.message ?? "Failed to add lead." };
  }

  // Door-knock credit for entering this lead — same lead_history shape
  // updateLeadDisposition already writes (field_changed: 'disposition',
  // source defaults to 'user' at the column level), so this becomes a
  // door_knock_events row through the exact same existing path. Written
  // unconditionally (even with no disposition picked) since the ask is
  // "entering the lead while nearby counts," not "picking a disposition
  // while nearby counts" — old_value is "None" because the lead didn't
  // exist a moment ago, so there's no prior state to reference.
  let newDispositionName = "None";
  if (input.dispositionId) {
    const { data: dispositionRow } = await supabase
      .from("dispositions")
      .select("name")
      .eq("id", input.dispositionId)
      .maybeSingle();
    newDispositionName = dispositionRow?.name ?? "Unknown";
  }
  // Best-effort — the lead itself is already saved at this point, same
  // convention as the note insert just below.
  await supabase.from("lead_history").insert({
    lead_id: data.id,
    user_id: session.userId,
    field_changed: "disposition",
    old_value: "None",
    new_value: newDispositionName,
    event_lat: input.eventLat ?? null,
    event_lng: input.eventLng ?? null,
  });

  const noteText = input.notes?.trim();
  if (noteText) {
    // Best-effort — the lead itself is already saved at this point, so a
    // note-insert failure shouldn't be reported as the whole action failing.
    await supabase.from("lead_notes").insert({
      lead_id: data.id,
      user_id: session.userId,
      note: noteText,
    });
  }

  return { ok: true, lead: { ...data, entered_by_name: session.fullName } };
}

export type SubmitAppointmentInput = {
  leadId: string;
  scheduledAt: string; // ISO 8601
  responses: Record<string, string>; // appointment_form_fields.id -> answer, every value a string (see iOS Models.swift's customFieldResponses comment for why)
  nameChanged: boolean;
  updatedFirstName: string | null;
  updatedLastName: string | null;
  phoneChanged: boolean;
  updatedPhone: string | null;
};

export type SubmitAppointmentResult = { ok: true; updatedLead: Lead } | { ok: false; error: string };

// Mirrors AppointmentsRepository.createAppointment + the name-update path in
// NewAppointmentSheet.swift exactly, so an appointment submitted here behaves
// identically to one submitted from the iOS app — same default-status
// lookup, same RPC for the name edit (not a plain table update — a closer
// assigned later could be outside their own zip territory, which
// update_lead_name_for_appointment already accounts for regardless of
// caller), same unconditional refetch afterward so the caller sees the
// lead's disposition auto-flip to "Appt Set"
// (set_lead_appt_status_on_appointment, schema.sql) immediately rather than
// on some unrelated next reload.
export async function submitAppointment(
  input: SubmitAppointmentInput
): Promise<SubmitAppointmentResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();

  if (input.nameChanged) {
    const { error: nameError } = await supabase.rpc("update_lead_name_for_appointment", {
      p_lead_id: input.leadId,
      p_first_name: input.updatedFirstName,
      p_last_name: input.updatedLastName,
    });
    if (nameError) {
      return { ok: false, error: `Couldn't update name: ${nameError.message}` };
    }
  }

  // Plain update (not a security-definer RPC like the name change above)
  // — leads_update RLS already permits this rep to edit any field on a
  // lead they can currently see, the same condition that made the name
  // RPC's own check pass in the first place; phone isn't zip-scoped or
  // otherwise sensitive enough to need its own dedicated function.
  if (input.phoneChanged) {
    const { error: phoneError } = await supabase
      .from("leads")
      .update({ phone: input.updatedPhone, updated_at: new Date().toISOString() })
      .eq("id", input.leadId);
    if (phoneError) {
      return { ok: false, error: `Couldn't update phone: ${phoneError.message}` };
    }
  }

  const { data: defaultStatus, error: statusError } = await supabase
    .from("appointment_statuses")
    .select("id")
    .eq("is_default", true)
    .single();

  if (statusError || !defaultStatus) {
    return {
      ok: false,
      error: statusError?.message ?? "No default appointment status is configured.",
    };
  }

  // Service-role for this one insert — see createAdminClient's case-4
  // comment: appointments_insert's own policy is `created_by = auth.uid()`
  // with zero admin-conditional logic, but a confirmed RLS enforcement
  // bug reliably fails this exact check for non-admin sessions even when
  // created_by is genuinely their own uid. created_by is still hardcoded
  // to this same request's already-verified session, never client-
  // supplied.
  const adminClient = createAdminClient();
  const { error: insertError } = await adminClient.from("appointments").insert({
    lead_id: input.leadId,
    scheduled_at: input.scheduledAt,
    status_id: defaultStatus.id,
    custom_field_responses: input.responses,
    created_by: session.userId,
  });

  if (insertError) {
    return { ok: false, error: insertError.message };
  }

  const { data: refreshed, error: refetchError } = await supabase
    .from("leads")
    .select(
      "id, first_name, last_name, address_line, city, state, zipcode, phone, lat, lng, geocode_precision, disposition_id, prior_sale_date, is_manual, entered_by, special_list_id, profiles!entered_by(full_name), created_at, updated_at"
    )
    .eq("id", input.leadId)
    .single();

  if (refetchError || !refreshed) {
    // The appointment itself was created successfully — say so, rather than
    // implying the whole operation failed just because the follow-up
    // refetch hiccuped.
    return {
      ok: false,
      error: `Appointment created, but couldn't refresh the lead: ${refetchError?.message ?? "unknown error"}`,
    };
  }

  const { profiles, ...rest } = refreshed as unknown as Omit<Lead, "entered_by_name"> & {
    profiles: { full_name: string } | null;
  };

  return { ok: true, updatedLead: { ...rest, entered_by_name: profiles?.full_name ?? null } };
}

export type AddNoteResult =
  | { ok: true; note: { id: string; note: string; created_at: string; author_name: string } }
  | { ok: false; error: string };

export async function addLeadNote(
  leadId: string,
  note: string,
  // Same door-knock location capture as updateLeadDisposition — a note
  // add counts as a door-knock event exactly like a disposition change
  // does (schema.sql's door_knock_events view unions both).
  eventLat?: number,
  eventLng?: number
): Promise<AddNoteResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const text = note.trim();
  if (!text) return { ok: false, error: "Note can't be empty." };

  const supabase = await createClient();

  const { data, error } = await supabase
    .from("lead_notes")
    .insert({
      lead_id: leadId,
      user_id: session.userId,
      note: text,
      event_lat: eventLat ?? null,
      event_lng: eventLng ?? null,
    })
    .select("id, note, created_at")
    .single();

  if (error || !data) {
    return { ok: false, error: error?.message ?? "Failed to add note." };
  }

  return {
    ok: true,
    note: {
      id: data.id,
      note: data.note,
      created_at: data.created_at,
      author_name: session.fullName,
    },
  };
}

export type ToggleRouteStopVisitedResult = { ok: true } | { ok: false; error: string };

// Route stop visited-tracking, scoped to the live route panel only (not
// surfaced in Route History) — saved to the DB so a page refresh mid-route
// doesn't lose progress. Gated purely by routes_own RLS (owner or admin),
// normal session-scoped client, no admin client needed. Read-modify-write
// on one small array is fine at this scale (one rep's own route); a
// double-tap from two tabs at once is a low-stakes race, not worth a
// separate RPC just to avoid.
export async function toggleRouteStopVisited(
  routeId: string,
  leadId: string,
  visited: boolean
): Promise<ToggleRouteStopVisitedResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();

  const { data: route, error: fetchError } = await supabase
    .from("routes")
    .select("visited_lead_ids")
    .eq("id", routeId)
    .single();
  if (fetchError || !route) {
    return { ok: false, error: fetchError?.message ?? "Route not found." };
  }

  const current = new Set(route.visited_lead_ids as string[]);
  if (visited) current.add(leadId);
  else current.delete(leadId);

  const { error } = await supabase
    .from("routes")
    .update({ visited_lead_ids: Array.from(current) })
    .eq("id", routeId);
  if (error) return { ok: false, error: error.message };

  return { ok: true };
}

export type ArchiveLeadResult = { ok: true } | { ok: false; error: string };

// team_lead or higher (getTeamLeadSession) — a fresh permission tier,
// distinct from getAdminSession's admin-only gate used elsewhere in this
// file. The real security boundary is archive_lead's own inline role
// check (schema.sql, security definer) — this is just a clean UI gate/
// error instead of letting a rep's attempt fail silently at the DB.
export async function archiveLead(leadId: string): Promise<ArchiveLeadResult> {
  const session = await getTeamLeadSession();
  if (!session) return { ok: false, error: "Not authorized to archive leads." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("archive_lead", { p_lead_id: leadId });
  if (error) return { ok: false, error: error.message };

  revalidatePath("/leads");
  revalidatePath("/admin/leads/archived");
  return { ok: true };
}

export type GetSpecialLeadDetailsResult =
  | { ok: true; details: SpecialLeadDetails }
  | { ok: false; error: string };

// The original appointment(s) a special lead came from plus every
// appointment set from it since. get_special_lead_details checks list
// access itself, since access holders can't read those appointments
// directly.
export async function getSpecialLeadDetails(leadId: string): Promise<GetSpecialLeadDetailsResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_special_lead_details", { p_lead_id: leadId });
  if (error) return { ok: false, error: error.message };

  return { ok: true, details: (data as SpecialLeadDetails | null) ?? { sources: [], appointments: [] } };
}
