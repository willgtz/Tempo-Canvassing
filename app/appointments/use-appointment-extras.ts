"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { AppointmentNote } from "@/app/admin/appointments/types";
import type { Hic } from "./send-hic/types";

export type ExtrasStatus = "loading" | "ready" | "error";

type NoteRow = {
  id: string;
  appointment_id: string;
  user_id: string;
  note: string;
  created_at: string;
  profiles: { full_name: string } | null;
};

// Notes and HICs for the appointment that's open, loaded when its panel
// opens instead of every note and HIC for every appointment up front.
//
// Fetched with the signed-in user's own browser client, so Supabase RLS
// decides exactly what comes back: the same appointment_notes_select and
// hics_select rules the page used before (admins everything; others only
// notes on appointments they're assigned to and HICs they created or are
// the sales rep on; the site survey tech nothing). Not a Server Action on
// purpose: Next runs those one at a time, so they'd queue behind other
// panel calls.
//
// Each appointment loads once; after that, changes come from the panel's
// own callbacks (setNotes/setHics). When the page's server data refreshes
// (Refresh, or an action's revalidatePath), pass the new data as
// refreshToken: everything loaded so far is re-fetched quietly in the
// background (the panel keeps showing what it has, nothing unmounts).
export function useAppointmentExtras(
  selectedId: string | null,
  { includeArchivedHics, refreshToken }: { includeArchivedHics: boolean; refreshToken?: unknown }
) {
  const [notes, setNotes] = useState<AppointmentNote[]>([]);
  const [hics, setHics] = useState<Hic[]>([]);
  const [status, setStatus] = useState<Record<string, ExtrasStatus>>({});
  const [reloadKey, setReloadKey] = useState(0);
  const loaded = useRef(new Set<string>());
  // Loaded before a refresh: re-fetch without showing a loading state.
  const stale = useRef(new Set<string>());
  const lastToken = useRef(refreshToken);

  useEffect(() => {
    if (lastToken.current === refreshToken) return;
    lastToken.current = refreshToken;
    if (loaded.current.size === 0) return;
    for (const id of loaded.current) stale.current.add(id);
    loaded.current.clear();
    setReloadKey((k) => k + 1);
  }, [refreshToken]);

  useEffect(() => {
    if (!selectedId || loaded.current.has(selectedId)) return;
    const id = selectedId;
    const ac = new AbortController();
    const background = stale.current.has(id);
    if (!background) setStatus((s) => ({ ...s, [id]: "loading" }));

    const supabase = createClient();
    let hicQuery = supabase.from("hics").select("*").eq("appointment_id", id);
    if (!includeArchivedHics) hicQuery = hicQuery.is("archived_at", null);

    Promise.all([
      supabase
        .from("appointment_notes")
        .select("id, appointment_id, user_id, note, created_at, profiles!user_id(full_name)")
        .eq("appointment_id", id)
        .order("created_at", { ascending: false })
        .abortSignal(ac.signal),
      hicQuery.order("created_at", { ascending: false }).abortSignal(ac.signal),
    ])
      .then(([n, h]) => {
        if (ac.signal.aborted) return;
        if (n.error || h.error) {
          // A failed background refresh keeps what's already shown.
          if (!background) setStatus((s) => ({ ...s, [id]: "error" }));
          return;
        }
        const fetchedNotes: AppointmentNote[] = ((n.data ?? []) as unknown as NoteRow[]).map((r) => ({
          id: r.id,
          appointment_id: r.appointment_id,
          user_id: r.user_id,
          note: r.note,
          created_at: r.created_at,
          author_name: r.profiles?.full_name ?? "Unknown",
        }));
        const fetchedHics = (h.data ?? []) as Hic[];
        // Keep anything added locally while this was loading (e.g. a note
        // saved before the list arrived); otherwise the server copy wins.
        setNotes((prev) => {
          const ids = new Set(fetchedNotes.map((x) => x.id));
          const localOnly = prev.filter((x) => x.appointment_id === id && !ids.has(x.id));
          return [...localOnly, ...fetchedNotes, ...prev.filter((x) => x.appointment_id !== id)];
        });
        setHics((prev) => {
          const ids = new Set(fetchedHics.map((x) => x.id));
          const localOnly = prev.filter((x) => x.appointment_id === id && !ids.has(x.id));
          return [...localOnly, ...fetchedHics, ...prev.filter((x) => x.appointment_id !== id)];
        });
        loaded.current.add(id);
        stale.current.delete(id);
        setStatus((s) => ({ ...s, [id]: "ready" }));
      })
      .catch(() => {
        if (!ac.signal.aborted && !background) setStatus((s) => ({ ...s, [id]: "error" }));
      });

    // Closing or switching panels cancels the request; reopening refetches.
    return () => ac.abort();
  }, [selectedId, includeArchivedHics, reloadKey]);

  return {
    notes,
    setNotes,
    hics,
    setHics,
    status: selectedId ? (status[selectedId] ?? "loading") : ("ready" as ExtrasStatus),
    retry: () => setReloadKey((k) => k + 1),
  };
}
