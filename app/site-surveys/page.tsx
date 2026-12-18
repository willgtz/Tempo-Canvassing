import { requireSession } from "@/lib/auth/session";
import { viewerKind } from "@/lib/site-surveys/server";
import { laDate } from "@/lib/site-surveys/time";
import { SurveyCalendar } from "./ui/calendar";

export default async function SiteSurveysPage({ searchParams }: { searchParams: Promise<{ survey?: string }> }) {
  const session = await requireSession();
  const { survey } = await searchParams;
  const kind = viewerKind(session);
  const today = laDate(new Date());
  // Reps get the same calendar, read-only, with only surveys they close (RLS).
  return <SurveyCalendar viewer={kind} initialSurveyId={survey ?? null} today={today} />;
}
