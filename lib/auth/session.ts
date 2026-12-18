import "server-only";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getAuthContext } from "./core";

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
// The lookup itself is shared per request (lib/auth/core.ts); the tech
// lockdown below stays outside that cache and runs on every call.
export async function getSession(): Promise<UserSession | null> {
  const ctx = await getAuthContext();
  if (!ctx) return null;

  if (ctx.role === "site_survey_tech") {
    const path = (await headers()).get("x-pathname") ?? "";
    if (path && !isTechAllowedPath(path)) {
      if (path.startsWith("/api/")) return null;
      redirect("/site-surveys");
    }
  }

  return { userId: ctx.userId, email: ctx.email, fullName: ctx.fullName, role: ctx.role };
}

export async function requireSession(): Promise<UserSession> {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }
  return session;
}
