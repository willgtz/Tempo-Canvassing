"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/admin/appointments", label: "Appointments" },
  { href: "/admin/appointments/statuses", label: "Statuses" },
  { href: "/admin/appointments/form-fields", label: "Form Fields" },
  { href: "/admin/appointments/section-order", label: "Detail Panel Order" },
  { href: "/admin/appointments/slideshow", label: "Slideshow" },
];

export function AppointmentsSubnav() {
  const pathname = usePathname();

  return (
    // One swipeable line on phones so it never wraps or pushes the calendar down.
    <nav className="flex gap-4 overflow-x-auto whitespace-nowrap border-b border-black/10 px-3 py-1.5 text-xs [scrollbar-width:none] md:px-6 md:py-2 md:text-sm dark:border-white/10">
      {TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={
              active
                ? "font-medium underline underline-offset-4"
                : "text-black/60 hover:underline dark:text-white/60"
            }
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
