"use client";

import { useState, useTransition } from "react";
import { updateDisposition, deleteDisposition } from "./actions";

export type Disposition = {
  id: string;
  name: string;
  color: string;
  sort_order: number;
  is_default: boolean;
  special_only: boolean;
  // Used by the nightly lead-aging job (New Homeowner -> Enfin Pin ->
  // Aged Lead): can't be deleted or made special-only. system_only ones
  // are set only by the job, so they can't be the default either.
  aging_role: string | null;
  system_only: boolean;
};

export function DispositionRow({ disposition }: { disposition: Disposition }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(disposition.name);
  const [color, setColor] = useState(disposition.color);
  const [sortOrder, setSortOrder] = useState(String(disposition.sort_order));
  const [isDefault, setIsDefault] = useState(disposition.is_default);
  const [specialOnly, setSpecialOnly] = useState(disposition.special_only);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleCancel() {
    setName(disposition.name);
    setColor(disposition.color);
    setSortOrder(String(disposition.sort_order));
    setIsDefault(disposition.is_default);
    setSpecialOnly(disposition.special_only);
    setError(null);
    setEditing(false);
  }

  function handleSave() {
    setError(null);
    startTransition(async () => {
      const result = await updateDisposition(disposition.id, {
        name,
        color,
        sortOrder: Number(sortOrder),
        isDefault,
        specialOnly,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setEditing(false);
    });
  }

  function handleDelete() {
    if (!confirm(`Delete disposition "${disposition.name}"?`)) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteDisposition(disposition.id);
      if (!result.ok) setError(result.error);
    });
  }

  if (editing) {
    return (
      <tr className="border-t border-black/5 dark:border-white/10">
        <td className="px-3 py-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded border border-black/15 px-2 py-1 text-sm dark:border-white/20 dark:bg-transparent"
          />
        </td>
        <td className="px-3 py-2">
          <input
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            className="h-8 w-14"
          />
        </td>
        <td className="px-3 py-2">
          <input
            type="number"
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
            className="w-20 rounded border border-black/15 px-2 py-1 text-sm dark:border-white/20 dark:bg-transparent"
          />
        </td>
        <td className="px-3 py-2">
          <input
            type="checkbox"
            checked={isDefault}
            disabled={specialOnly || disposition.system_only}
            onChange={(e) => setIsDefault(e.target.checked)}
          />
        </td>
        <td className="px-3 py-2">
          <input
            type="checkbox"
            checked={specialOnly}
            disabled={!!disposition.aging_role}
            onChange={(e) => {
              setSpecialOnly(e.target.checked);
              if (e.target.checked) setIsDefault(false);
            }}
          />
        </td>
        <td className="px-3 py-2 text-right">
          <div className="flex justify-end gap-2">
            <button
              onClick={handleCancel}
              disabled={isPending}
              className="rounded border border-black/15 px-2 py-1 text-xs disabled:opacity-50 dark:border-white/20"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={isPending}
              className="rounded bg-black px-2 py-1 text-xs text-white disabled:opacity-50 dark:bg-white dark:text-black"
            >
              Save
            </button>
          </div>
          {error && (
            <p className="mt-1 text-right text-xs text-red-600 dark:text-red-400">{error}</p>
          )}
        </td>
      </tr>
    );
  }

  return (
    <tr className="border-t border-black/5 dark:border-white/10">
      <td className="px-3 py-2">
        {disposition.name}
        {disposition.aging_role && (
          <span className="mt-0.5 block text-xs text-black/50 dark:text-white/50">
            {disposition.system_only ? "Set automatically by lead aging" : "Used by lead aging"}
          </span>
        )}
      </td>
      <td className="px-3 py-2">
        <span className="inline-flex items-center gap-2">
          <span
            className="inline-block h-4 w-4 rounded-full border border-black/10 dark:border-white/20"
            style={{ backgroundColor: disposition.color }}
          />
          <span className="text-xs text-black/60 dark:text-white/60">{disposition.color}</span>
        </span>
      </td>
      <td className="px-3 py-2 tabular-nums">{disposition.sort_order}</td>
      <td className="px-3 py-2">{disposition.is_default ? "Default" : ""}</td>
      <td className="px-3 py-2">{disposition.special_only ? "Yes" : ""}</td>
      <td className="px-3 py-2 text-right">
        <div className="flex justify-end gap-2">
          <button
            onClick={() => setEditing(true)}
            className="rounded border border-black/15 px-2 py-1 text-xs dark:border-white/20"
          >
            Edit
          </button>
          {!disposition.aging_role && (
            <button
              onClick={handleDelete}
              disabled={isPending}
              className="rounded border border-red-300 px-2 py-1 text-xs text-red-600 disabled:opacity-50 dark:border-red-800 dark:text-red-400"
            >
              Delete
            </button>
          )}
        </div>
        {error && (
          <p className="mt-1 text-right text-xs text-red-600 dark:text-red-400">{error}</p>
        )}
      </td>
    </tr>
  );
}
