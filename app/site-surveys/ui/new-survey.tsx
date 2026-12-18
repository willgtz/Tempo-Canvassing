"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AddressAutocomplete } from "@/components/address-autocomplete";
import { formatDay } from "@/lib/site-surveys/time";
import { listReadyAppointments, matchAddress, type AddressMatch, type ReadyAppointment } from "../actions";
import { BookingFlow, type BookingTarget } from "./booking-flow";
import { Sheet } from "./sheet";
import { MatchList } from "./survey-detail";

// "+ New Survey" for the tech and admins: type the address, link to the
// matching appointment (or save as unlinked), then pick the time.
export function NewSurveySheet({ onClose, onBooked }: { onClose: () => void; onBooked: (surveyId: string) => void }) {
  const [line, setLine] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [zip, setZip] = useState("");
  const [matches, setMatches] = useState<AddressMatch[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [unlinked, setUnlinked] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [target, setTarget] = useState<BookingTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, startSearch] = useTransition();
  const [ready, setReady] = useState<ReadyAppointment[] | null>(null);

  useEffect(() => {
    let live = true;
    void listReadyAppointments().then((r) => live && setReady(r));
    return () => {
      live = false;
    };
  }, []);

  // Typing an address (or a name) narrows the ready list.
  const readyShown = useMemo(() => {
    const words = line.toLowerCase().split(/\s+/).filter(Boolean);
    if (!ready || !words.length) return ready ?? [];
    return ready.filter((a) => {
      const hay = `${a.customer_name} ${a.address}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [ready, line]);

  const fullAddress = [line, [city, state].filter(Boolean).join(", "), zip].filter(Boolean).join(" ");

  function search() {
    setError(null);
    setShowAll(false);
    setUnlinked(false);
    startSearch(async () => {
      const r = await matchAddress(line, zip);
      if (!r.ok) setError(r.error);
      else {
        setMatches(r.matches);
        if (r.matches.length === 0) setUnlinked(true);
      }
    });
  }

  function pickReady(a: ReadyAppointment) {
    setTarget({ kind: "book", appointmentId: a.appointment_id, summary: { name: a.customer_name, address: a.address, email: a.email } });
  }

  function pickAppointment(m: AddressMatch) {
    setTarget({ kind: "book", appointmentId: m.appointment_id, summary: { name: m.customer_name, address: m.address, email: null } });
  }

  if (target) {
    return (
      <Sheet title="New site survey: pick a time" onClose={onClose} z={70} tall>
        <button type="button" onClick={() => setTarget(null)} className="mb-3 text-sm font-medium text-blue-600 dark:text-blue-400">
          ‹ Change customer
        </button>
        <BookingFlow target={target} onDone={onBooked} />
      </Sheet>
    );
  }

  const exact = (matches ?? []).filter((m) => m.match_type === "exact");
  const possible = (matches ?? []).filter((m) => m.match_type === "possible");

  return (
    <Sheet title="New site survey" onClose={onClose} z={70} tall>
      <div className="space-y-4">
        <div className="space-y-2">
          <label className="text-xs font-medium">Customer address</label>
          <AddressAutocomplete
            value={line}
            onChange={(v) => {
              setLine(v);
              setMatches(null);
            }}
            onSelect={(r) => {
              setLine(r.addressLine);
              setCity(r.city ?? "");
              setState(r.state ?? "");
              setZip(r.zipcode ?? "");
              setMatches(null);
            }}
            placeholder="Start typing the address…"
            className="w-full rounded-lg border border-black/15 bg-white px-3 py-1.5 text-base dark:border-white/20 dark:bg-white/[0.03] md:text-sm"
          />
          <div className="flex gap-2">
            <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="City" className="min-w-0 flex-[2]" />
            <Input value={state} onChange={(e) => setState(e.target.value)} placeholder="State" className="min-w-0 flex-1" />
            <Input value={zip} onChange={(e) => setZip(e.target.value)} placeholder="ZIP" inputMode="numeric" className="min-w-0 flex-1" />
          </div>
          <Button type="button" size="lg" disabled={!line.trim() || isSearching} onClick={search} className="w-full">
            {isSearching ? "Searching appointments…" : "Find appointment"}
          </Button>
        </div>

        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        {matches === null && !unlinked && (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-semibold">Ready to schedule</p>
              <p className="text-[11px] text-black/50 dark:text-white/50">Signed HIC, no survey · last 60 days</p>
            </div>
            <div className="max-h-[45dvh] space-y-1.5 overflow-y-auto overscroll-contain rounded-xl border border-black/10 p-1.5 dark:border-white/10">
              {ready === null ? (
                <p className="p-2 text-sm text-black/50 dark:text-white/50">Loading…</p>
              ) : readyShown.length === 0 ? (
                <p className="p-2 text-sm text-black/50 dark:text-white/50">
                  {ready.length === 0 ? "Every recent signed HIC already has a survey." : "None match — tap Find appointment to search all appointments."}
                </p>
              ) : (
                readyShown.map((a) => (
                  <button
                    key={a.appointment_id}
                    type="button"
                    onClick={() => pickReady(a)}
                    className="block w-full rounded-lg border border-black/10 p-2.5 text-left active:bg-black/5 dark:border-white/10 dark:active:bg-white/5"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{a.customer_name}</span>
                      {a.signed_at && <span className="shrink-0 text-[11px] text-black/50 dark:text-white/50">Signed {formatDay(a.signed_at)}</span>}
                    </span>
                    <span className="block truncate text-xs text-black/60 dark:text-white/60">{a.address || "No address"}</span>
                    {a.closer_name && <span className="block truncate text-xs text-black/50 dark:text-white/50">Closer: {a.closer_name}</span>}
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {matches && exact.length === 1 && !showAll && !unlinked && (
          <div className="space-y-2 rounded-xl border border-green-600/30 bg-green-600/5 p-3">
            <p className="text-sm font-medium text-green-800 dark:text-green-300">Matched one appointment — the survey will show on it.</p>
            <MatchList matches={exact} onPick={pickAppointment} pickLabel="Use" />
            <button type="button" onClick={() => setShowAll(true)} className="text-xs text-black/60 underline dark:text-white/60">
              Not this one
            </button>
          </div>
        )}

        {matches && (exact.length > 1 || showAll || (exact.length === 0 && possible.length > 0)) && !unlinked && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{exact.length > 1 ? "Several appointments match — pick one:" : "Possible matches:"}</p>
            <MatchList matches={showAll ? matches : exact.length > 1 ? exact : possible} onPick={pickAppointment} pickLabel="Use" />
            <Button type="button" variant="secondary" size="md" onClick={() => setUnlinked(true)} className="w-full">
              None of these — save as unlinked
            </Button>
          </div>
        )}

        {unlinked && (
          <div className="space-y-2 rounded-xl border border-black/10 p-3 dark:border-white/10">
            <p className="text-sm font-medium">No matching appointment — save as Unlinked</p>
            <p className="text-xs text-black/60 dark:text-white/60">
              It shows on the calendar and in the Unlinked list until someone links it to an appointment.
            </p>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name" className="w-full" />
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone" type="tel" className="w-full" />
            <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email (for the confirmation)" type="email" className="w-full" />
            <Button
              type="button"
              size="lg"
              disabled={!name.trim()}
              className="w-full"
              onClick={() =>
                setTarget({
                  kind: "book",
                  appointmentId: null,
                  unlinked: { name, phone, email, addressLine: line, city, state, zip },
                  summary: { name, address: fullAddress, email: email || null },
                })
              }
            >
              Next: pick a time
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
