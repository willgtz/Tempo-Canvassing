import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadSettings } from "@/lib/site-surveys/server";
import { SettingsClient } from "./settings-client";

export default async function SiteSurveySettingsPage() {
  const session = await requireSession();
  if (session.role !== "admin" && session.role !== "super_admin") redirect("/site-surveys");
  const settings = await loadSettings(createAdminClient());
  return <SettingsClient initial={settings} isPreview={process.env.VERCEL_ENV !== "production"} />;
}
