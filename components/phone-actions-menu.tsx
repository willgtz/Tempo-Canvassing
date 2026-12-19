"use client";

import { useEffect, useRef, useState } from "react";

// Tapping a customer's phone number opens a small menu: Call, Text, or
// Copy. Call/Text are plain tel:/sms: links, so the phone's own dialer or
// Messages app takes over (on a Mac, a paired iPhone/FaceTime). Same
// look and behavior as AddressActionsMenu.
export function PhoneActionsMenu({ phone, className }: { phone: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  // Digits (and a leading +) only: "(555) 123-4567" -> "5551234567".
  const dial = phone.trim().replace(/(?!^\+)[^\d]/g, "");
  if (!dial.replace("+", "")) return <span className={className}>{phone}</span>;

  function handleCopy() {
    navigator.clipboard?.writeText(phone.trim()).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const item = "block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10";

  return (
    <div className="relative inline-block" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={
          className ??
          "text-left text-sm text-blue-600 underline decoration-blue-600/30 underline-offset-2 hover:decoration-blue-600 dark:text-blue-400 dark:decoration-blue-400/30"
        }
      >
        {phone}
      </button>
      {open && (
        <div className="absolute left-0 z-20 mt-1 w-44 overflow-hidden rounded-xl border border-black/15 bg-white p-1 shadow-lg dark:border-white/20 dark:bg-neutral-900">
          <a href={`tel:${dial}`} onClick={() => setOpen(false)} className={item}>
            Call
          </a>
          <a href={`sms:${dial}`} onClick={() => setOpen(false)} className={item}>
            Text
          </a>
          <button type="button" onClick={handleCopy} className={item}>
            {copied ? "Copied!" : "Copy number"}
          </button>
        </div>
      )}
    </div>
  );
}
