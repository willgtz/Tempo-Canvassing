import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { UserSession } from "@/lib/auth/session";
import { DASHBOARD_SECTION_IDS } from "./company-sections";

// Sections of the company dashboard this user can see on their
// Company tab. Only team leads ever have any; admins use the admin
// dashboard itself.
export async function getCompanyDashboardSections(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  session: UserSession
): Promise<string[]> {
  if (session.role !== "team_lead") return [];
  const { data } = await supabase
    .from("company_dashboard_access")
    .select("sections")
    .eq("user_id", session.userId)
    .maybeSingle();
  return ((data?.sections ?? []) as string[]).filter((id) => DASHBOARD_SECTION_IDS.has(id));
}
