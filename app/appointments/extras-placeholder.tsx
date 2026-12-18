"use client";

import type { ExtrasStatus } from "./use-appointment-extras";

// Shown in an appointment panel while its notes and HICs load (see
// use-appointment-extras.ts), or if that load failed.
export function ExtrasPlaceholder({ status, label, onRetry }: { status: ExtrasStatus; label: string; onRetry: () => void }) {
  if (status === "error") {
    return (
      <p className="text-sm text-red-600 dark:text-red-400">
        Couldn&apos;t load {label}.{" "}
        <button type="button" onClick={onRetry} className="font-medium underline">
          Retry
        </button>
      </p>
    );
  }
  return <div className="h-9 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" aria-label={`Loading ${label}`} />;
}
