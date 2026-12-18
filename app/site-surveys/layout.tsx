import Link from "next/link";
import { requireSession } from "@/lib/auth/session";
import { NotificationsBell } from "@/components/notifications-bell";
import { SignOutButton } from "@/components/sign-out-button";
import { MobileTabBar, MobileTabBarSpacer } from "@/components/mobile-tab-bar";

const PILL =
  "rounded-full border border-black/15 px-3 py-1.5 text-sm font-medium text-black transition-transform duration-100 hover:bg-black/5 active:scale-95 active:bg-black/10 dark:border-white/20 dark:text-white dark:hover:bg-white/10 dark:active:bg-white/20";

// Role-based navigation: the tech only gets the site survey pages; reps
// and admins get their usual links plus the survey pages they can use.
export default async function SiteSurveysLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const isTech = session.role === "site_survey_tech";
  const isAdmin = session.role === "admin" || session.role === "super_admin";

  const links = isTech
    ? [
        { href: "/site-surveys", label: "Calendar" },
        { href: "/site-surveys/availability", label: "My Availability" },
      ]
    : isAdmin
      ? [
          { href: "/admin/dashboard", label: "Dashboard" },
          { href: "/admin/appointments", label: "Appointments" },
          { href: "/admin/hics", label: "HICs" },
          { href: "/site-surveys", label: "Site Surveys" },
          { href: "/site-surveys/availability", label: "Tech Availability" },
          { href: "/site-surveys/settings", label: "Survey Settings" },
        ]
      : [
          { href: "/dashboard", label: "Dashboard" },
          { href: "/leads", label: "Leads" },
          { href: "/appointments", label: "Appointments" },
        ];

  return (
    // Locked to the screen like the appointments page, so the calendar
    // scrolls inside itself; other survey pages scroll in the inner div.
    <div className="flex h-dvh flex-col overflow-hidden">
      {/* No name here: one tight row of links leaves more room for the calendar. */}
      <nav className="hidden items-center border-b border-black/10 px-6 py-2 md:flex dark:border-white/10">
        <div className="flex flex-wrap items-center gap-2">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className={PILL}>
              {l.label}
            </Link>
          ))}
          {!isTech && <NotificationsBell userId={session.userId} />}
          <SignOutButton />
        </div>
      </nav>
      <div className="flex items-center justify-between gap-3 border-b border-black/10 px-3 py-1.5 md:hidden dark:border-white/10">
        <span className="text-sm font-medium">Site Surveys</span>
        <div className="flex items-center gap-3">
          {isAdmin && (
            <Link href="/site-surveys/settings" className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Settings
            </Link>
          )}
          {isAdmin && (
            <Link href="/site-surveys/availability" className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Availability
            </Link>
          )}
          {!isTech && <NotificationsBell userId={session.userId} />}
          <SignOutButton />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
      <MobileTabBarSpacer />
      <MobileTabBar isAdmin={isAdmin} isSiteSurveyTech={isTech} />
    </div>
  );
}
