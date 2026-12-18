import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { viewerKind } from "@/lib/site-surveys/server";
import { AvailabilityClient } from "../ui/availability-client";
import { getAvailabilityPageData } from "./actions";

export default async function AvailabilityPage() {
  const session = await requireSession();
  const kind = viewerKind(session);
  if (kind === "rep") redirect("/site-surveys");
  const page = await getAvailabilityPageData();
  if (!page?.technician) {
    return (
      <div className="mx-auto w-full max-w-2xl p-6 text-sm text-black/60 dark:text-white/60">
        No site survey technician yet. On the Reps page, set someone&apos;s role to &ldquo;site survey tech&rdquo; and their availability will show
        here.
      </div>
    );
  }
  return (
    <AvailabilityClient
      // Remount after saves so the editors pick up fresh data.
      key={JSON.stringify(page.data).length + page.settings.availability_mode}
      technician={page.technician}
      settings={page.settings}
      data={page.data}
      today={page.today}
      isAdmin={kind === "admin"}
    />
  );
}
