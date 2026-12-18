"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useSlideIn } from "@/lib/use-slide-in";
import { cn } from "@/components/ui/cn";

// Bottom sheet on phones, centered card from sm up. Portaled to body so
// it works from inside the (transformed) appointment panels — same
// reasoning as SendHicModal.
export function Sheet({
  title,
  onClose,
  children,
  wide = false,
  tall = false,
  z = 60,
}: {
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  // Phones: open nearly full height (for sheets with long lists).
  tall?: boolean;
  z?: 60 | 70 | 80;
}) {
  const visible = useSlideIn();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <>
      <div
        className={cn("fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity duration-200", visible ? "opacity-100" : "opacity-0")}
        style={{ zIndex: z - 1 }}
        onClick={onClose}
      />
      <div
        style={{ zIndex: z }}
        className={cn(
          "fixed inset-x-0 bottom-0 flex w-full flex-col overflow-hidden rounded-t-2xl border-t border-black/10 bg-white shadow-xl transition-all duration-200 ease-out dark:border-white/10 dark:bg-neutral-950 sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:-translate-x-1/2 sm:rounded-xl sm:border",
          tall ? "h-[94dvh] sm:h-auto sm:max-h-[90dvh]" : "max-h-[90dvh]",
          wide ? "sm:max-w-2xl" : "sm:max-w-lg",
          visible
            ? "translate-y-0 opacity-100 sm:-translate-y-1/2"
            : "translate-y-full opacity-0 sm:-translate-y-1/2 sm:scale-95"
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-black/10 px-5 py-3 dark:border-white/10">
          <div className="min-w-0 text-lg font-semibold">{title}</div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full px-2 py-1 text-sm font-medium text-black/50 hover:bg-black/5 dark:text-white/50 dark:hover:bg-white/10"
          >
            Close
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}>
          {children}
        </div>
      </div>
    </>,
    document.body
  );
}
