"use client";

import { PickerInput } from "@/components/ui/picker-input";
import { useEffect, useState, useTransition } from "react";
import {
  updateLeadDisposition,
  updateLeadPriorSaleDate,
  updateLeadName,
  addLeadNote,
  archiveLead,
  getLeadVisibility,
  type LeadVisibilityEntry,
} from "./actions";
import { SetAppointmentModal } from "./set-appointment-modal";
import { DispositionSelect } from "./disposition-select";
import { AddressActionsMenu } from "@/components/address-actions-menu";
import { PhoneActionsMenu } from "@/components/phone-actions-menu";
import { getCurrentLocation, distanceFeet } from "@/lib/geo";
import { useSlideIn } from "@/lib/use-slide-in";
import { cn } from "@/components/ui/cn";
import type { AppointmentFormField, Disposition, Lead } from "./types";
import type { SpecialList } from "@/lib/special-lists";
import { StarIcon } from "./star-icon";
import { SpecialLeadDetailsSection } from "./special-lead-details";
import { LinkifiedText } from "@/components/linkified-text";

const VISIBILITY_REASON_LABELS: Record<string, string> = {
  admin: "Admin",
  zip: "Zip coverage",
  manual_entry: "Entered this lead",
  teammate_manual_entry: "Teammate of who entered it",
  team_lead_zip: "Team lead for this zip",
  appointment_assignment: "Assigned to an appointment",
  special_list_access: "Has access to this list",
};

type Note = {
  id: string;
  note: string;
  created_at: string;
  author_name: string;
};

type HistoryEntry = {
  id: string;
  fieldChanged: string;
  oldValue: string | null;
  newValue: string | null;
  changedAt: string;
  authorName: string;
};

export function LeadDetailPanel({
  lead,
  dispositions,
  specialList,
  appointmentFormFields,
  isAdmin,
  canArchive,
  doorKnockRadiusFeet,
  onClose,
  onDispositionSaved,
  onPriorSaleDateSaved,
  onLeadUpdated,
  onArchived,
  onFixLocation,
}: {
  lead: Lead;
  dispositions: Disposition[];
  // Set for a special list lead: its locked main status. The disposition
  // picker below becomes its sub-dispo.
  specialList: SpecialList | null;
  appointmentFormFields: AppointmentFormField[];
  isAdmin: boolean;
  canArchive: boolean;
  doorKnockRadiusFeet: number;
  onClose: () => void;
  onDispositionSaved: (leadId: string, dispositionId: string | null) => void;
  onPriorSaleDateSaved: (leadId: string, priorSaleDate: string | null) => void;
  onLeadUpdated: (lead: Lead) => void;
  onArchived: (leadId: string) => void;
  onFixLocation: (lead: Lead) => void;
}) {
  const visible = useSlideIn();
  const [showSetAppointment, setShowSetAppointment] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [firstNameDraft, setFirstNameDraft] = useState(lead.first_name ?? "");
  const [lastNameDraft, setLastNameDraft] = useState(lead.last_name ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [isSavingName, startNameSave] = useTransition();
  const [dispositionId, setDispositionId] = useState(lead.disposition_id ?? "");
  const [dispositionError, setDispositionError] = useState<string | null>(null);
  const [isSavingDisposition, startDispositionSave] = useTransition();
  const [doorKnockNotice, setDoorKnockNotice] = useState<string | null>(null);

  const [priorSaleDate, setPriorSaleDate] = useState(lead.prior_sale_date ?? "");
  const [priorSaleDateError, setPriorSaleDateError] = useState<string | null>(null);
  const [isSavingPriorSaleDate, startPriorSaleDateSave] = useTransition();

  const [notes, setNotes] = useState<Note[] | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [newNote, setNewNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [isSavingNote, startNoteSave] = useTransition();

  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [isArchiving, startArchiving] = useTransition();

  const [visibility, setVisibility] = useState<LeadVisibilityEntry[] | null>(null);
  const [visibilityError, setVisibilityError] = useState<string | null>(null);

  // Only admins remove special list leads (archive_lead enforces it too).
  const canRemove = specialList ? isAdmin : canArchive;

  function handleArchive() {
    const message = specialList
      ? `Remove this lead from ${specialList.name}? It disappears for everyone with access. You can restore it from Manage Leads → Archived.`
      : "Archive this lead? It will disappear from the map and list for everyone.";
    if (!confirm(message)) return;
    setArchiveError(null);
    startArchiving(async () => {
      const result = await archiveLead(lead.id);
      if (!result.ok) {
        setArchiveError(result.error);
        return;
      }
      onArchived(lead.id);
    });
  }

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/leads/${lead.id}/notes`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Failed to load notes.");
        return (await res.json()) as Note[];
      })
      .then((data) => {
        if (!cancelled) setNotes(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setNotesError(err.message);
      });

    fetch(`/api/leads/${lead.id}/history`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Failed to load history.");
        return (await res.json()) as HistoryEntry[];
      })
      .then((data) => {
        if (!cancelled) setHistory(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setHistoryError(err.message);
      });

    return () => {
      cancelled = true;
    };
  }, [lead.id]);

  // Admin-only — skip the call entirely for a rep/team_lead, who'd just
  // get lead_visibility's "Not authorized" exception back anyway.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    getLeadVisibility(lead.id).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setVisibilityError(result.error);
        return;
      }
      setVisibility(result.visibility);
    });
    return () => {
      cancelled = true;
    };
  }, [lead.id, isAdmin]);

  const dispositionChanged = (dispositionId || null) !== (lead.disposition_id ?? null);
  const priorSaleDateChanged = (priorSaleDate || null) !== (lead.prior_sale_date ?? null);

  // Auto-dismisses after a few seconds — this is a brief, non-blocking
  // notice (the door-knock plan's "soft check": the save always happens
  // regardless), not something that should linger and require dismissal.
  useEffect(() => {
    if (!doorKnockNotice) return;
    const t = setTimeout(() => setDoorKnockNotice(null), 4000);
    return () => clearTimeout(t);
  }, [doorKnockNotice]);

  // Best-effort location capture for door-knock verification — a
  // disposition change or note add always saves either way (this is the
  // "soft check" from the door-knock plan), this only decides what
  // (if anything) to tell the rep about it. The DB trigger
  // (compute_door_knock_verification*, schema.sql) is the actual system
  // of record and always recomputes verified/distance_ft itself from
  // the coordinates passed to the server action below.
  async function captureDoorKnockLocation(): Promise<{ lat?: number; lng?: number }> {
    let location: { lat: number; lng: number } | null = null;
    try {
      // Always a brand-new GPS fix (never a cached reading): door-knock
      // verification decides pay, so the location must be where the rep is
      // at the moment they save.
      location = await getCurrentLocation();
    } catch {
      // Falls through to the "can't verify your location" notice below.
    }

    if (lead.lat == null || lead.lng == null) {
      setDoorKnockNotice("Can't verify — this lead has no location on file");
    } else if (!location) {
      setDoorKnockNotice("Can't verify your location");
    } else {
      const distance = distanceFeet(location.lat, location.lng, lead.lat, lead.lng);
      if (distance > doorKnockRadiusFeet) {
        setDoorKnockNotice("Too far from lead — won't count toward your door count");
      }
      // In range: no notice, silent normal save.
    }

    return location ? { lat: location.lat, lng: location.lng } : {};
  }

  function handleSavePriorSaleDate() {
    setPriorSaleDateError(null);
    startPriorSaleDateSave(async () => {
      const result = await updateLeadPriorSaleDate(lead.id, priorSaleDate || null);
      if (!result.ok) {
        setPriorSaleDateError(result.error);
        return;
      }
      onPriorSaleDateSaved(lead.id, priorSaleDate || null);
    });
  }

  function handleSaveDisposition() {
    setDispositionError(null);
    startDispositionSave(async () => {
      const { lat, lng } = await captureDoorKnockLocation();
      const result = await updateLeadDisposition(lead.id, dispositionId || null, lat, lng);
      if (!result.ok) {
        setDispositionError(result.error);
        return;
      }
      onDispositionSaved(lead.id, dispositionId || null);
    });
  }

  function handleSaveName() {
    setNameError(null);
    startNameSave(async () => {
      const firstName = firstNameDraft.trim() || null;
      const lastName = lastNameDraft.trim() || null;
      const result = await updateLeadName(lead.id, firstName, lastName);
      if (!result.ok) {
        setNameError(result.error);
        return;
      }
      onLeadUpdated({ ...lead, first_name: firstName, last_name: lastName });
      setIsEditingName(false);
    });
  }

  function handleCancelEditName() {
    setFirstNameDraft(lead.first_name ?? "");
    setLastNameDraft(lead.last_name ?? "");
    setNameError(null);
    setIsEditingName(false);
  }

  function handleSaveNote() {
    const text = newNote.trim();
    if (!text) return;
    setNoteError(null);
    startNoteSave(async () => {
      const { lat, lng } = await captureDoorKnockLocation();
      const result = await addLeadNote(lead.id, text, lat, lng);
      if (!result.ok) {
        setNoteError(result.error);
        return;
      }
      setNotes((prev) => [result.note, ...(prev ?? [])]);
      setNewNote("");
    });
  }

  return (
    <>
      <div
        className={cn(
          "duo-side-backdrop fixed inset-0 z-40 bg-black/30 backdrop-blur-sm transition-opacity duration-200",
          visible ? "opacity-100" : "opacity-0"
        )}
        onClick={onClose}
      />
      {doorKnockNotice && (
        <div className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
          <div className="rounded-full bg-black/90 px-4 py-2 text-center text-sm text-white shadow-lg dark:bg-white/90 dark:text-black">
            {doorKnockNotice}
          </div>
        </div>
      )}
      <div
        className={cn(
          "duo-side-panel fixed right-0 top-0 z-50 h-full w-full max-w-md overflow-y-auto border-l border-black/10 bg-white p-6 shadow-xl transition-transform duration-200 ease-out dark:border-white/10 dark:bg-neutral-950",
          visible ? "translate-x-0" : "translate-x-full"
        )}
      >
        <div className="flex items-start justify-between gap-4">
          {isEditingName ? (
            <div className="flex-1 space-y-2">
              <div className="flex gap-2">
                <input
                  value={firstNameDraft}
                  onChange={(e) => setFirstNameDraft(e.target.value)}
                  placeholder="First name"
                  autoFocus
                  className="w-full min-w-0 rounded border border-black/15 px-2 py-1 text-sm dark:border-white/20 dark:bg-transparent"
                />
                <input
                  value={lastNameDraft}
                  onChange={(e) => setLastNameDraft(e.target.value)}
                  placeholder="Last name"
                  className="w-full min-w-0 rounded border border-black/15 px-2 py-1 text-sm dark:border-white/20 dark:bg-transparent"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleSaveName}
                  disabled={isSavingName}
                  className="rounded bg-black px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
                >
                  {isSavingName ? "Saving…" : "Save"}
                </button>
                <button
                  onClick={handleCancelEditName}
                  disabled={isSavingName}
                  className="rounded border border-black/15 px-2.5 py-1 text-xs disabled:opacity-50 dark:border-white/20"
                >
                  Cancel
                </button>
              </div>
              {nameError && <p className="text-xs text-red-600 dark:text-red-400">{nameError}</p>}
            </div>
          ) : (
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              {[lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Lead"}
              <button
                onClick={() => setIsEditingName(true)}
                className="text-xs font-normal text-black/40 hover:text-black dark:text-white/40 dark:hover:text-white"
              >
                Edit
              </button>
            </h2>
          )}
          <button
            onClick={onClose}
            className="shrink-0 text-sm text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
          >
            Close
          </button>
        </div>

        <div className="mt-1 text-sm text-black/70 dark:text-white/70">
          <AddressActionsMenu
            addressLine={lead.address_line}
            city={lead.city}
            state={lead.state}
            zipcode={lead.zipcode}
            lat={lead.lat}
            lng={lead.lng}
            className="text-left text-sm text-black/70 underline decoration-black/30 underline-offset-2 hover:decoration-black dark:text-white/70 dark:decoration-white/30 dark:hover:decoration-white"
          />
        </div>
        {lead.phone && (
          <div className="mt-1">
            <PhoneActionsMenu phone={lead.phone} />
          </div>
        )}

        {specialList && (
          <p
            className="mt-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
            style={{ borderColor: specialList.color }}
          >
            <StarIcon color={specialList.color} className="h-4 w-4" />
            {specialList.name}
          </p>
        )}

        {lead.is_manual && (
          <p className="mt-2 inline-block rounded border border-black/20 px-2 py-1 text-xs text-black/60 dark:border-white/30 dark:text-white/60">
            Entered manually by {lead.entered_by_name ?? "Unknown"} — may be outside their
            assigned zip.
          </p>
        )}

        <button
          onClick={() => setShowSetAppointment(true)}
          className="mt-3 rounded border border-black/15 px-3 py-1.5 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
        >
          Set Appointment
        </button>

        {/* No extra permission gate — anyone who can see this panel can
            already edit this lead (leads_select/leads_update share the
            same RLS clauses), matching how disposition/notes editing
            already works here. */}
        <button
          onClick={() => onFixLocation(lead)}
          className="mt-3 ml-2 rounded border border-black/15 px-3 py-1.5 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
        >
          Fix Location
        </button>

        {canRemove && (
          <button
            onClick={handleArchive}
            disabled={isArchiving}
            className="mt-3 ml-2 rounded border border-red-300 px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/30"
          >
            {isArchiving ? "Removing…" : specialList ? "Remove from list" : "Archive"}
          </button>
        )}
        {archiveError && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{archiveError}</p>}

        {isAdmin ? (
          <div className="mt-6 space-y-2 border-t border-black/10 pt-4 dark:border-white/10">
            <label className="text-xs font-medium">Sold Date</label>
            <div className="flex items-center gap-2">
              <PickerInput
                type="date"
                value={priorSaleDate}
                onChange={(e) => setPriorSaleDate(e.target.value)}
                className="rounded border border-black/15 px-2 py-1 text-sm dark:border-white/20 dark:bg-transparent"
              />
              <button
                onClick={handleSavePriorSaleDate}
                disabled={!priorSaleDateChanged || isSavingPriorSaleDate}
                className="rounded bg-black px-3 py-1 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
              >
                {isSavingPriorSaleDate ? "Saving…" : "Save"}
              </button>
            </div>
            {priorSaleDateError && (
              <p className="text-xs text-red-600 dark:text-red-400">{priorSaleDateError}</p>
            )}
          </div>
        ) : null}

        {isAdmin && (
          <details className="mt-4 space-y-2 border-t border-black/10 pt-4 text-sm dark:border-white/10">
            <summary className="cursor-pointer select-none text-xs font-medium">
              Who can see this lead{visibility ? ` (${visibility.length})` : ""}
            </summary>
            {visibilityError && (
              <p className="mt-2 text-xs text-red-600 dark:text-red-400">{visibilityError}</p>
            )}
            {!visibility && !visibilityError && (
              <p className="mt-2 text-xs text-black/50 dark:text-white/50">Loading…</p>
            )}
            {visibility && visibility.length === 0 && (
              <p className="mt-2 text-xs italic text-black/40 dark:text-white/40">
                No active user currently has visibility into this lead.
              </p>
            )}
            {visibility && visibility.length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {visibility.map((v) => (
                  <li key={v.userId} className="text-xs">
                    <span className="font-medium">{v.fullName}</span>{" "}
                    <span className="text-black/50 dark:text-white/50">
                      — {v.reasons.map((r) => VISIBILITY_REASON_LABELS[r] ?? r).join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}

        {!isAdmin && (
          lead.prior_sale_date && (
            <p className="mt-2 text-sm text-black/70 dark:text-white/70">
              Sold {new Date(`${lead.prior_sale_date}T00:00:00`).toLocaleDateString()}
            </p>
          )
        )}

        <div className="mt-6 space-y-2 border-t border-black/10 pt-4 dark:border-white/10">
          <label className="text-xs font-medium">{specialList ? "Sub-dispo" : "Disposition"}</label>
          {specialList && (
            <p className="text-xs text-black/50 dark:text-white/50">
              The main status always stays {specialList.name}.
            </p>
          )}
          <div className="flex items-center gap-2">
            <DispositionSelect dispositions={dispositions} value={dispositionId} onChange={setDispositionId} />
            <button
              onClick={handleSaveDisposition}
              disabled={!dispositionChanged || isSavingDisposition}
              className="rounded bg-black px-3 py-1 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
            >
              {isSavingDisposition ? "Saving…" : "Save"}
            </button>
          </div>
          {dispositionError && (
            <p className="text-xs text-red-600 dark:text-red-400">{dispositionError}</p>
          )}
        </div>

        {specialList && <SpecialLeadDetailsSection leadId={lead.id} isAdmin={isAdmin} />}

        <div className="mt-6 space-y-3 border-t border-black/10 pt-4 dark:border-white/10">
          <h3 className="text-sm font-medium">Notes</h3>

          <div className="space-y-1">
            <textarea
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              rows={3}
              placeholder="Add a note…"
              className="w-full rounded border border-black/15 px-2 py-1 text-base md:text-sm dark:border-white/20 dark:bg-transparent"
            />
            <div className="flex items-center gap-2">
              <button
                onClick={handleSaveNote}
                disabled={!newNote.trim() || isSavingNote}
                className="rounded bg-black px-3 py-1 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-black"
              >
                {isSavingNote ? "Saving…" : "Save Note"}
              </button>
              {noteError && (
                <span className="text-xs text-red-600 dark:text-red-400">{noteError}</span>
              )}
            </div>
            <p className="text-xs text-black/40 dark:text-white/40">
              Notes can&apos;t be edited or deleted once saved.
            </p>
          </div>

          <div className="space-y-3 border-t border-black/10 pt-3 dark:border-white/10">
            {notesError && <p className="text-xs text-red-600 dark:text-red-400">{notesError}</p>}
            {notes === null && !notesError && (
              <p className="text-xs text-black/50 dark:text-white/50">Loading notes…</p>
            )}
            {notes?.length === 0 && (
              <p className="text-xs italic text-black/40 dark:text-white/40">No notes yet.</p>
            )}
            {notes?.map((n, i) => (
              <div
                key={n.id}
                className={cn(
                  "rounded-lg p-2 text-sm",
                  // Alternating shading, not a border per-note — with
                  // notes running back-to-back with no other separator,
                  // it was hard to tell at a glance where one ends and
                  // the next begins.
                  i % 2 === 0 ? "bg-black/[0.03] dark:bg-white/[0.05]" : ""
                )}
              >
                <p className="text-xs text-black/50 dark:text-white/50">
                  {n.author_name} · {new Date(n.created_at).toLocaleString()}
                </p>
                <p className="whitespace-pre-wrap break-words"><LinkifiedText text={n.note} /></p>
              </div>
            ))}
          </div>
        </div>

        <details className="mt-6 border-t border-black/10 pt-4 dark:border-white/10">
          <summary className="cursor-pointer select-none text-sm font-medium">History</summary>
          <div className="mt-3 space-y-3">
            {historyError && <p className="text-xs text-red-600 dark:text-red-400">{historyError}</p>}
            {history === null && !historyError && (
              <p className="text-xs text-black/50 dark:text-white/50">Loading history…</p>
            )}
            {history?.length === 0 && (
              <p className="text-xs italic text-black/40 dark:text-white/40">No history yet.</p>
            )}
            {history?.map((h) => (
              <div key={h.id} className="text-sm">
                <p className="text-xs text-black/50 dark:text-white/50">
                  {h.authorName} · {new Date(h.changedAt).toLocaleString()}
                </p>
                <p>
                  {h.fieldChanged}: {h.oldValue ?? "—"} → {h.newValue ?? "—"}
                </p>
              </div>
            ))}
          </div>
        </details>
      </div>

      {showSetAppointment && (
        <SetAppointmentModal
          lead={lead}
          formFields={appointmentFormFields}
          onClose={() => setShowSetAppointment(false)}
          onSubmitted={(updatedLead) => {
            onLeadUpdated(updatedLead);
            setShowSetAppointment(false);
          }}
        />
      )}
    </>
  );
}
