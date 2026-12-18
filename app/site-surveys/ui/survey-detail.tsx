"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/components/ui/cn";
import { LinkifiedText } from "@/components/linkified-text";
import { formatDay, formatLongDay, formatRange, formatTime } from "@/lib/site-surveys/time";
import {
  NEED_ACCESS_LABEL,
  NEEDS_REVIEW_LABEL,
  RECIPIENT_LABEL,
  STATUS_LABEL,
  SURVEY_STATUSES,
  type NeedAccessReason,
  type SurveyDetail as Detail,
  type SurveyStatus,
} from "@/lib/site-surveys/types";
import {
  addSurveyNote,
  cancelSurvey,
  dismissReview,
  getSurveyDetail,
  linkSurvey,
  matchAddress,
  resendSurveyEmails,
  setSurveyStatus,
  uploadSurveyPhoto,
  type AddressMatch,
} from "../actions";
import { BookingFlow } from "./booking-flow";
import { mapsUrl, StatusChip, surveyAddress, useSurveyChanges } from "./bits";
import { Sheet } from "./sheet";

const EVENT_LABEL: Record<string, string> = {
  created: "Scheduled",
  rescheduled: "Rescheduled",
  status_changed: "Status changed",
  note_added: "Note added",
  linked: "Linked to appointment",
  review_dismissed: "Review dismissed",
  emails_resent: "Emails resent",
  appointment_deleted: "Appointment deleted",
  conflict_flagged: "Flagged: time blocked",
};

// Shrinks a phone photo to ~1280px JPEG so it fits a server action.
async function shrinkPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read photo"))), "image/jpeg", 0.8));
}

function describeEvent(e: Detail["events"][number]): string {
  const d = e.details as Record<string, string | boolean | null>;
  if (e.event_type === "created") {
    return `${formatDay(String(d.start))} ${formatTime(String(d.start))}${d.tech_override ? " · tech override" : ""}${d.outside_availability ? " · outside availability" : ""}`;
  }
  if (e.event_type === "rescheduled") {
    return `${formatDay(String(d.from))} ${formatTime(String(d.from))} → ${formatDay(String(d.to))} ${formatTime(String(d.to))}${d.tech_override ? " · tech override" : ""}`;
  }
  if (e.event_type === "status_changed") {
    const to = STATUS_LABEL[d.to as SurveyStatus] ?? d.to;
    const from = STATUS_LABEL[d.from as SurveyStatus] ?? d.from;
    const reason = d.need_access_reason ? ` (${NEED_ACCESS_LABEL[d.need_access_reason as NeedAccessReason]})` : "";
    return `${from} → ${to}${reason}`;
  }
  return "";
}

function emailSummary(log: Detail["emailLog"]): { lines: string[]; at: string | null } {
  if (!log.length) return { lines: [], at: null };
  const latestEvent = log[0].event;
  const batch = log.filter((l) => l.event === latestEvent && Math.abs(new Date(l.created_at).getTime() - new Date(log[0].created_at).getTime()) < 120000);
  const sent = batch.filter((l) => l.status === "sent").map((l) => RECIPIENT_LABEL[l.recipient_type].toLowerCase());
  const lines: string[] = [];
  if (sent.length) lines.push(`Email sent to ${[...new Set(sent)].join(", ")} — ${formatTime(log[0].created_at)}`);
  for (const l of batch.filter((b) => b.status !== "sent")) {
    lines.push(`Email to ${RECIPIENT_LABEL[l.recipient_type].toLowerCase()} ${l.status === "failed" ? "failed" : "not sent"}: ${l.reason ?? "unknown reason"}`);
  }
  return { lines, at: log[0].created_at };
}

export function SurveyDetailSheet({ surveyId, onClose, onChanged }: { surveyId: string; onClose: () => void; onChanged?: () => void }) {
  const [detail, setDetail] = useState<Detail | null | undefined>(undefined);
  const [view, setView] = useState<"main" | "reschedule">("main");

  const refresh = useCallback(async () => {
    setDetail(await getSurveyDetail(surveyId));
  }, [surveyId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void refresh();
  }, [refresh]);
  useSurveyChanges(() => void refresh(), { surveyId });

  const changed = () => {
    void refresh();
    onChanged?.();
  };

  if (view === "reschedule" && detail) {
    return (
      <Sheet title="Reschedule survey" onClose={() => setView("main")} z={70}>
        <BookingFlow
          target={{
            kind: "reschedule",
            surveyId,
            summary: { name: detail.survey.customer_name, address: surveyAddress(detail.survey), email: detail.survey.customer_email },
          }}
          onDone={() => {
            setView("main");
            changed();
          }}
        />
      </Sheet>
    );
  }

  return (
    <Sheet
      title={detail ? (detail.survey.customer_name ?? "Site survey") : "Site survey"}
      onClose={onClose}
      z={70}
    >
      {detail === undefined && <p className="py-8 text-center text-sm text-black/50 dark:text-white/50">Loading…</p>}
      {detail === null && <p className="py-8 text-center text-sm text-black/50 dark:text-white/50">This survey isn&apos;t available.</p>}
      {detail && <DetailBody detail={detail} onReschedule={() => setView("reschedule")} onChanged={changed} />}
    </Sheet>
  );
}

function DetailBody({ detail, onReschedule, onChanged }: { detail: Detail; onReschedule: () => void; onChanged: () => void }) {
  const s = detail.survey;
  const address = surveyAddress(s);
  const email = emailSummary(detail.emailLog);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showHistory, setShowHistory] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const isDisposition = ["not_home", "unable_to_reach", "need_access"].includes(s.status);

  function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setError(null);
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error);
      else onChanged();
    });
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={s.status} reason={s.need_access_reason} />
          {detail.conflict && <span className="rounded-full bg-red-600/10 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:text-red-300">Conflict: outside availability</span>}
          {detail.overlaps && <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">Overlaps another survey</span>}
          {s.tech_override && <span className="rounded-full bg-black/5 px-2 py-0.5 text-[11px] font-medium text-black/60 dark:bg-white/10 dark:text-white/60">Tech override</span>}
          {!s.appointment_id && <span className="rounded-full bg-black/5 px-2 py-0.5 text-[11px] font-medium text-black/60 dark:bg-white/10 dark:text-white/60">Unlinked</span>}
        </div>
        <p className="text-base font-semibold">{formatLongDay(s.arrival_window_start)}</p>
        <p className="text-sm">Arrival between {formatRange(s.arrival_window_start, s.arrival_window_end)}</p>
        {detail.viewer !== "rep" && (
          <p className="text-xs text-black/50 dark:text-white/50">
            Tech calendar: {formatTime(s.scheduled_start)}–{formatTime(s.scheduled_end)}
            {detail.technicianName ? ` · ${detail.technicianName}` : ""}
          </p>
        )}
      </div>

      {s.needs_review && detail.canManage && (
        <ReviewBanner detail={detail} onChanged={onChanged} />
      )}

      <div className="space-y-1.5 text-sm">
        {address && (
          <a href={mapsUrl(address)} target="_blank" rel="noopener noreferrer" className="block text-blue-600 underline-offset-2 hover:underline dark:text-blue-400">
            {address}
          </a>
        )}
        {s.customer_phone && (
          <a href={`tel:${s.customer_phone.replace(/[^\d+]/g, "")}`} className="block text-blue-600 dark:text-blue-400">
            {s.customer_phone}
          </a>
        )}
        {s.customer_email && <p className="text-black/70 dark:text-white/70">{s.customer_email}</p>}
        <p className="text-black/60 dark:text-white/60">
          {s.appointment_id
            ? `Closer: ${detail.closerName ?? "—"}${detail.appointmentScheduledAt ? ` · appointment ${formatDay(detail.appointmentScheduledAt)}` : ""}`
            : "Not linked to an appointment yet"}
        </p>
      </div>

      {(detail.canReschedule || detail.canCancel) && (
        <div className="flex flex-wrap gap-2">
          {detail.canReschedule && (
            <Button type="button" size="lg" variant={isDisposition ? "primary" : "secondary"} onClick={onReschedule} className="flex-1">
              Reschedule
            </Button>
          )}
          {detail.canCancel && <CancelButton surveyId={s.id} onChanged={onChanged} />}
        </div>
      )}

      {detail.canManage && <StatusEditor detail={detail} onChanged={onChanged} />}

      {!s.appointment_id && detail.canManage && !s.needs_review && <LinkSearch surveyId={s.id} defaultLine={s.address_line ?? ""} defaultZip={s.zip ?? ""} onChanged={onChanged} />}

      <section className="space-y-2">
        <p className="text-sm font-medium">Notes</p>
        {detail.canManage && <NoteComposer surveyId={s.id} onSaved={onChanged} />}
        {detail.notes.length === 0 && <p className="text-xs text-black/50 dark:text-white/50">No notes yet.</p>}
        <ul className="space-y-2">
          {detail.notes.map((n) => (
            <li key={n.id} className="rounded-lg bg-black/[0.03] p-2.5 text-sm dark:bg-white/[0.04]">
              {n.body && (
                <p className="whitespace-pre-wrap">
                  <LinkifiedText text={n.body} />
                </p>
              )}
              {n.photos.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {n.photos.map((p) =>
                    p.url ? (
                      <a key={p.path} href={p.url} target="_blank" rel="noopener noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                        <img src={p.url} alt="Survey photo" className="h-20 w-20 rounded-md object-cover" />
                      </a>
                    ) : null
                  )}
                </div>
              )}
              <p className="mt-1 text-[11px] text-black/50 dark:text-white/50">
                {n.author_name} · {formatDay(n.created_at)} {formatTime(n.created_at)}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">Emails</p>
          {detail.canManage && detail.emailLog.length > 0 && (
            <button
              type="button"
              disabled={isPending}
              onClick={() => run(() => resendSurveyEmails(s.id))}
              className="rounded-full px-2.5 py-1 text-xs font-medium text-blue-600 hover:bg-blue-600/10 disabled:opacity-50 dark:text-blue-400"
            >
              {isPending ? "Sending…" : "Resend"}
            </button>
          )}
        </div>
        {email.lines.length === 0 && <p className="text-xs text-black/50 dark:text-white/50">No emails yet (they send a few seconds after saving).</p>}
        {email.lines.map((l, i) => (
          <p key={i} className={cn("text-xs", l.startsWith("Email sent") ? "text-green-700 dark:text-green-400" : "text-amber-700 dark:text-amber-400")}>
            {l}
          </p>
        ))}
        {detail.emailLog.length > 0 && (
          <button type="button" onClick={() => setShowLog((v) => !v)} className="text-xs text-black/50 underline dark:text-white/50">
            {showLog ? "Hide" : "Show"} full email log
          </button>
        )}
        {showLog && (
          <ul className="space-y-1 text-[11px] text-black/60 dark:text-white/60">
            {detail.emailLog.map((l) => (
              <li key={l.id}>
                {formatDay(l.created_at)} {formatTime(l.created_at)} · {l.event} · {RECIPIENT_LABEL[l.recipient_type]} {l.recipient_email ? `(${l.recipient_email})` : ""} · {l.status}
                {l.reason ? ` — ${l.reason}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <button type="button" onClick={() => setShowHistory((v) => !v)} className="text-sm font-medium">
          History {showHistory ? "▴" : "▾"}
        </button>
        {showHistory && (
          <ul className="mt-2 space-y-1.5 text-xs text-black/70 dark:text-white/70">
            {detail.events.map((e) => (
              <li key={e.id}>
                <span className="font-medium">{EVENT_LABEL[e.event_type] ?? e.event_type}</span>
                {describeEvent(e) ? ` · ${describeEvent(e)}` : ""}
                <span className="text-black/45 dark:text-white/45">
                  {" "}
                  — {e.actor_name ?? "System"}, {formatDay(e.created_at)} {formatTime(e.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

function CancelButton({ surveyId, onChanged }: { surveyId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  if (!open) {
    return (
      <Button type="button" size="lg" variant="secondary" onClick={() => setOpen(true)} className="flex-1 text-red-600 dark:text-red-400">
        Cancel survey
      </Button>
    );
  }
  return (
    <div className="w-full space-y-2 rounded-lg border border-red-500/30 p-3">
      <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" className="w-full" />
      <div className="flex gap-2">
        <Button type="button" variant="secondary" size="md" onClick={() => setOpen(false)} className="flex-1">
          Keep it
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="md"
          disabled={isPending}
          className="flex-1"
          onClick={() =>
            startTransition(async () => {
              const r = await cancelSurvey(surveyId, reason);
              if (!r.ok) setError(r.error);
              else onChanged();
            })
          }
        >
          {isPending ? "Canceling…" : "Cancel survey"}
        </Button>
      </div>
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

function StatusEditor({ detail, onChanged }: { detail: Detail; onChanged: () => void }) {
  const [status, setStatus] = useState<SurveyStatus>(detail.survey.status);
  const [reason, setReason] = useState<NeedAccessReason | "">(detail.survey.need_access_reason ?? "");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const dirty = status !== detail.survey.status || (status === "need_access" && reason !== (detail.survey.need_access_reason ?? ""));

  return (
    <section className="space-y-2 rounded-xl border border-black/10 p-3 dark:border-white/10">
      <p className="text-sm font-medium">Status / disposition</p>
      <div className="flex flex-wrap gap-1.5">
        {SURVEY_STATUSES.map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatus(st)}
            className={cn(
              "rounded-full border px-3 py-1.5 text-xs font-medium",
              status === st ? "border-blue-600 bg-blue-600 text-white" : "border-black/15 dark:border-white/20"
            )}
          >
            {STATUS_LABEL[st]}
          </button>
        ))}
      </div>
      {status === "need_access" && (
        <Select value={reason} onChange={(e) => setReason(e.target.value as NeedAccessReason)} className="w-full">
          <option value="">What access is needed?</option>
          {Object.entries(NEED_ACCESS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      )}
      {dirty && (
        <>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={status === "completed" ? "Note (optional): how it went" : "Note (optional)"}
            rows={2}
            className="w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-base dark:border-white/20 dark:bg-white/[0.03] md:text-sm"
          />
          <Button
            type="button"
            size="lg"
            disabled={isPending || (status === "need_access" && !reason)}
            className="w-full"
            onClick={() =>
              startTransition(async () => {
                setError(null);
                const r = await setSurveyStatus({ surveyId: detail.survey.id, status, needAccessReason: reason || null, note });
                if (!r.ok) setError(r.error);
                else {
                  setNote("");
                  onChanged();
                }
              })
            }
          >
            {isPending ? "Saving…" : `Save as ${STATUS_LABEL[status]}`}
          </Button>
        </>
      )}
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </section>
  );
}

function NoteComposer({ surveyId, onSaved }: { surveyId: string; onSaved: () => void }) {
  const [body, setBody] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  function save() {
    setError(null);
    startTransition(async () => {
      const paths: string[] = [];
      for (const file of photos) {
        const fd = new FormData();
        fd.set("surveyId", surveyId);
        try {
          fd.set("photo", new File([await shrinkPhoto(file)], "photo.jpg", { type: "image/jpeg" }));
        } catch {
          setError("Couldn't read one of the photos.");
          return;
        }
        const r = await uploadSurveyPhoto(fd);
        if (!r.ok) {
          setError(r.error);
          return;
        }
        paths.push(r.path);
      }
      const r = await addSurveyNote(surveyId, body, paths);
      if (!r.ok) setError(r.error);
      else {
        setBody("");
        setPhotos([]);
        onSaved();
      }
    });
  }

  return (
    <div className="space-y-2">
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Add a note…"
        rows={2}
        className="w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-base dark:border-white/20 dark:bg-white/[0.03] md:text-sm"
      />
      <div className="flex items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => setPhotos((prev) => [...prev, ...Array.from(e.target.files ?? [])].slice(0, 6))}
        />
        <Button type="button" variant="secondary" size="md" onClick={() => fileRef.current?.click()}>
          📷 Photo{photos.length ? ` (${photos.length})` : ""}
        </Button>
        <Button type="button" size="md" disabled={isPending || (!body.trim() && photos.length === 0)} onClick={save} className="flex-1">
          {isPending ? "Saving…" : "Add note"}
        </Button>
      </div>
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

function ReviewBanner({ detail, onChanged }: { detail: Detail; onChanged: () => void }) {
  const s = detail.survey;
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error);
      else onChanged();
    });
  return (
    <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p className="text-amber-900 dark:text-amber-200">{NEEDS_REVIEW_LABEL[s.needs_review!] ?? "Needs review."}</p>
      <div className="flex flex-wrap gap-2">
        {s.needs_review === "suggested_link" && s.suggested_appointment_id && (
          <Button type="button" size="md" disabled={isPending} onClick={() => act(() => linkSurvey(s.id, s.suggested_appointment_id!))}>
            Link it
          </Button>
        )}
        <Button type="button" variant="secondary" size="md" disabled={isPending} onClick={() => act(() => dismissReview(s.id))}>
          {s.needs_review === "suggested_link" ? "Not a match" : "Keep survey"}
        </Button>
      </div>
      {s.needs_review === "appointment_deleted" && (
        <LinkSearch surveyId={s.id} defaultLine={s.address_line ?? ""} defaultZip={s.zip ?? ""} onChanged={onChanged} compact />
      )}
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

function LinkSearch({
  surveyId,
  defaultLine,
  defaultZip,
  onChanged,
  compact = false,
}: {
  surveyId: string;
  defaultLine: string;
  defaultZip: string;
  onChanged: () => void;
  compact?: boolean;
}) {
  const [line, setLine] = useState(defaultLine);
  const [zip, setZip] = useState(defaultZip);
  const [matches, setMatches] = useState<AddressMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <section className={cn("space-y-2", !compact && "rounded-xl border border-black/10 p-3 dark:border-white/10")}>
      <p className="text-sm font-medium">Link to an appointment</p>
      <div className="flex gap-2">
        <Input value={line} onChange={(e) => setLine(e.target.value)} placeholder="Street address" className="min-w-0 flex-[3]" />
        <Input value={zip} onChange={(e) => setZip(e.target.value)} placeholder="ZIP" className="min-w-0 flex-1" inputMode="numeric" />
      </div>
      <Button
        type="button"
        variant="secondary"
        size="md"
        disabled={isPending || !line.trim()}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const r = await matchAddress(line, zip);
            if (!r.ok) setError(r.error);
            else setMatches(r.matches);
          })
        }
      >
        {isPending ? "Searching…" : "Find appointments"}
      </Button>
      {matches && matches.length === 0 && <p className="text-xs text-black/50 dark:text-white/50">No appointments at that address.</p>}
      {matches && matches.length > 0 && (
        <MatchList
          matches={matches}
          onPick={(m) =>
            startTransition(async () => {
              const r = await linkSurvey(surveyId, m.appointment_id);
              if (!r.ok) setError(r.error);
              else onChanged();
            })
          }
        />
      )}
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </section>
  );
}

export function MatchList({ matches, onPick, pickLabel = "Link" }: { matches: AddressMatch[]; onPick: (m: AddressMatch) => void; pickLabel?: string }) {
  return (
    <ul className="space-y-2">
      {matches.map((m) => (
        <li key={m.appointment_id} className="flex items-center justify-between gap-2 rounded-lg border border-black/10 p-2.5 dark:border-white/10">
          <div className="min-w-0 text-sm">
            <p className="font-medium">
              {m.customer_name}{" "}
              <span className={cn("ml-1 rounded-full px-1.5 py-0.5 text-[10px]", m.match_type === "exact" ? "bg-green-600/10 text-green-700 dark:text-green-300" : "bg-black/5 text-black/60 dark:bg-white/10 dark:text-white/60")}>
                {m.match_type === "exact" ? "Exact match" : "Possible"}
              </span>
            </p>
            <p className="truncate text-xs text-black/60 dark:text-white/60">{m.address}</p>
            <p className="text-xs text-black/50 dark:text-white/50">
              Appt {formatDay(m.scheduled_at)}
              {m.closer_name ? ` · closer ${m.closer_name}` : ""}
            </p>
          </div>
          <Button type="button" size="md" onClick={() => onPick(m)}>
            {pickLabel}
          </Button>
        </li>
      ))}
    </ul>
  );
}
