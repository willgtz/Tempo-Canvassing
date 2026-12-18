import { requireSession } from "@/lib/auth/session";
import { viewerKind } from "@/lib/site-surveys/server";
import { laDate } from "@/lib/site-surveys/time";
import { SurveyCalendar } from "./ui/calendar";
import { RepSurveyList } from "./ui/rep-list";

export default async function SiteSurveysPage({ searchParams }: { searchParams: Promise<{ survey?: string }> }) {
  const session = await requireSession();
  const { survey } = await searchParams;
  const kind = viewerKind(session);
  const today = laDate(new Date());
  if (kind === "rep") return <RepSurveyList initialSurveyId={survey ?? null} today={today} />;
  return <SurveyCalendar viewer={kind} initialSurveyId={survey ?? null} today={today} />;
}
