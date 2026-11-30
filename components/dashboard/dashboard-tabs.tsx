import Link from "next/link";
import { cn } from "@/components/ui/cn";

// "My stats | Company" switcher, shown only to team leads an admin gave
// company dashboard access.
export function DashboardTabs({ active }: { active: "mine" | "company" }) {
  const tabs = [
    { id: "mine", href: "/dashboard", label: "My stats" },
    { id: "company", href: "/dashboard/company", label: "Company" },
  ] as const;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-4 md:px-6">
      <div className="inline-flex rounded-full border border-black/15 p-0.5 dark:border-white/20">
        {tabs.map((tab) => (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={active === tab.id ? "page" : undefined}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-medium",
              active === tab.id
                ? "bg-black text-white dark:bg-white dark:text-black"
                : "text-black/70 hover:bg-black/5 dark:text-white/70 dark:hover:bg-white/10"
            )}
          >
            {tab.label}
          </Link>
        ))}
      </div>
    </div>
  );
}
