import "server-only";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";

export type UserRole = "rep" | "team_lead" | "admin" | "super_admin" | "site_survey_tech";

// The site survey tech only ever sees the site survey part of the app.
// proxy.ts passes the request path along; anything else sends the tech
// back to the survey calendar (pages) or is refused (API). RLS is the
// real boundary — this keeps the UI clean.
const TECH_ALLOWED_PREFIXES = ["/site-surveys", "/api/site-surveys", "/login", "/reset-password", "/invite"];

export function isTechAllowedPath(path: string): boolean {
  return TECH_ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) || path === "/";
}

export type UserSession = {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
};

// Like getAdminSession/requireAdmin in lib/auth/admin.ts, but for any
// authenticated + active user regardless of role — used by rep-facing
// screens (e.g. app/leads) that admins should also be able to reach.
export async function getSession(): Promise<UserSession | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, role, active")
    .eq("id", user.id)
    .single();

  if (!profile || !profile.active) return null;

  if (profile.role === "site_survey_tech") {
    const path = (await headers()).get("x-pathname") ?? "";
    if (path && !isTechAllowedPath(path)) {
      if (path.startsWith("/api/")) return null;
      redirect("/site-surveys");
    }
  }

  return {
    userId: user.id,
    email: user.email ?? "",
    fullName: profile.full_name,
    role: profile.role as UserRole,
  };
}

export async function requireSession(): Promise<UserSession> {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }
  return session;
}
