"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

// A thin bar across the top of the screen from the moment someone taps a
// link to another page until that page arrives, so a tap always shows it
// registered, even when the next page takes a second on cell signal.
export function NavProgress() {
  const pathname = usePathname();
  const [startedOn, setStartedOn] = useState<string | null>(null);
  // Only "loading" while we're still on the page the tap happened on.
  const active = startedOn !== null && startedOn === pathname;

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || url.pathname === location.pathname) return;
      setStartedOn(location.pathname);
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // Safety: never leave the bar up if a navigation is abandoned.
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setStartedOn(null), 8000);
    return () => clearTimeout(t);
  }, [active]);

  if (!active) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden" aria-hidden>
      <div className="nav-progress-bar h-full bg-blue-600 dark:bg-blue-400" />
    </div>
  );
}
