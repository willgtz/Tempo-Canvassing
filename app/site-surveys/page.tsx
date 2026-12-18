import { requireSession } from "@/lib/auth/session";
import { viewerKind } from "@/lib/site-surveys/server";
import { laDate, laToUtc } from "@/lib/site-surveys/time";
import { rangeFor, rangeKey } from "@/lib/site-surveys/calendar-range";
import { listSurveysFor, surveyContext } from "@/lib/site-surveys/list";
import { SurveyCalendar, type SurveyCalendarSeed } from "./ui/calendar";

// When the seed was loaded (a server component renders once per request).
function serverNow(): number {
  return Date.now();
}

export default async function SiteSurveysPage({ searchParams }: { searchParams: Promise<{ survey?: string }> }) {
  const session = await requireSession();
  const { survey } = await searchParams;
  const kind = viewerKind(session);
  const today = laDate(new Date());

  // Load the calendar's opening view (today, Day, all statuses) here, so it
  // arrives with the page instead of in a second request after it. Same
  // code and same access rules as the listSurveys action the calendar uses
  // afterwards: surveys come through the user's own RLS client, so reps
  // still get only the surveys they close.
  const { from, to } = rangeFor("day", today, today, null);
  const res = await listSurveysFor(await surveyContext(session), {
    from: laToUtc(from, "00:00").toISOString(),
    to: laToUtc(to, "00:00").toISOString(),
    filter: "all",
  });
  const initial: SurveyCalendarSeed = {
    key: rangeKey("day", today, "all", null),
    items: res.items,
    blocks: res.blocks,
    technicianId: res.technicianId,
    at: serverNow(),
  };

  // Reps get the same calendar, read-only, with only surveys they close (RLS).
  return <SurveyCalendar viewer={kind} initialSurveyId={survey ?? null} today={today} initial={initial} />;
}
