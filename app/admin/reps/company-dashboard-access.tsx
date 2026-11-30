"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { DASHBOARD_SECTIONS, type DashboardSectionGroup } from "@/lib/dashboard/company-sections";
import { setCompanyDashboardSections } from "./actions";

const GROUPS: DashboardSectionGroup[] = ["Leads", "Door knocks", "Appointments"];

// Per team lead: which company dashboard sections they can see on the
// read-only Company tab of their own dashboard. None checked = no access.
export function CompanyDashboardAccess({ userId, initialSections }: { userId: string; initialSections: string[] }) {
  const [saved, setSaved] = useState(() => new Set(initialSections));
  const [selected, setSelected] = useState(() => new Set(initialSections));
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();

  const dirty = selected.size !== saved.size || [...selected].some((id) => !saved.has(id));

  function toggle(id: string) {
    setMessage(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function setGroup(ids: string[], on: boolean) {
    setMessage(null);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function handleSave() {
    setError(null);
    setMessage(null);
    const sections = [...selected];
    startSaving(async () => {
      const result = await setCompanyDashboardSections(userId, sections);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSaved(new Set(sections));
      setMessage(sections.length ? "Saved." : "Access removed.");
    });
  }

  return (
    <details className="mt-3 rounded-lg border border-black/10 p-2.5 dark:border-white/10">
      <summary className="cursor-pointer select-none text-sm font-medium">
        Company dashboard access{" "}
        <span className="text-xs font-normal text-black/50 dark:text-white/50">
          ({saved.size === 0 ? "none" : `${saved.size} of ${DASHBOARD_SECTIONS.length} sections`})
        </span>
      </summary>

      <div className="mt-3 space-y-3">
        <p className="text-xs text-black/50 dark:text-white/50">
          Checked sections show on a read-only &ldquo;Company&rdquo; tab on their dashboard, with numbers for every
          rep. No links into appointments and no CSV export.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => setGroup(DASHBOARD_SECTIONS.map((s) => s.id), true)}>
            Select all
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => setGroup(DASHBOARD_SECTIONS.map((s) => s.id), false)}>
            Clear
          </Button>
        </div>

        {GROUPS.map((group) => {
          const items = DASHBOARD_SECTIONS.filter((s) => s.group === group);
          const allOn = items.every((s) => selected.has(s.id));
          return (
            <div key={group} className="space-y-1">
              <div className="flex items-center gap-2">
                <p className="text-xs font-medium">{group}</p>
                <button
                  type="button"
                  onClick={() => setGroup(items.map((s) => s.id), !allOn)}
                  className="text-xs text-blue-600 hover:underline dark:text-blue-400"
                >
                  {allOn ? "None" : "All"}
                </button>
              </div>
              <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {items.map((s) => (
                  <label key={s.id} className="flex items-start gap-1.5 text-sm">
                    <input type="checkbox" className="mt-0.5" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                    {s.label}
                  </label>
                ))}
              </div>
            </div>
          );
        })}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={handleSave} disabled={isSaving || !dirty}>
            {isSaving ? "Saving…" : "Save access"}
          </Button>
          {message && <span className="text-sm text-green-700 dark:text-green-400">{message}</span>}
          {error && <span className="text-sm text-red-600 dark:text-red-400">{error}</span>}
        </div>
      </div>
    </details>
  );
}
