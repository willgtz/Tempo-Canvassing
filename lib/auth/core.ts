import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import type { UserRole } from "./session";

export type AuthContext = {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
};

// Who is signed in, and their live profile, looked up at most once per
// request. getSession, getAdminSession and getTeamLeadSession all build on
// this, so a layout + page (+ generateMetadata) share one lookup instead
// of each doing their own.
//
// React's cache() is scoped to the current request: it never shares a
// result between requests or users. (In Server Actions and Route Handlers
// it simply doesn't memoize, which is the same as before.) Never swap this
// for "use cache", unstable_cache or a module-level variable: those would
// serve one person's session to someone else.
//
// This never redirects; callers decide what to do with null.
export const getAuthContext = cache(async (): Promise<AuthContext | null> => {
  const supabase = await createClient();

  // getClaims verifies the access token locally (against the project's
  // public signing keys) instead of asking the Auth server every time. The
  // proxy (lib/supabase/proxy.ts) still calls getUser() on every request,
  // so a signed-out or revoked session has its cookies cleared before it
  // reaches here. If local verification isn't possible or fails for any
  // reason, fall back to getUser() exactly as before.
  // Only when the proxy just confirmed the session with the Auth server
  // (x-auth-verified); if that check couldn't happen (e.g. Auth was
  // unreachable), ask the Auth server here instead, as before.
  let userId: string | null = null;
  let email = "";
  const proxyVerified = (await headers()).get("x-auth-verified") === "1";
  const { data: claimsData, error: claimsError } = proxyVerified
    ? await supabase.auth.getClaims()
    : { data: null, error: true };
  const sub = claimsData?.claims?.sub;
  if (!claimsError && typeof sub === "string" && sub) {
    userId = sub;
    email = typeof claimsData?.claims?.email === "string" ? claimsData.claims.email : "";
  } else {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    userId = user.id;
    email = user.email ?? "";
  }

  // Read live every request: deactivation (active = false), deletion and
  // role changes take effect immediately.
  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, role, active")
    .eq("id", userId)
    .single();

  if (!profile || !profile.active) return null;

  return { userId, email, fullName: profile.full_name, role: profile.role as UserRole };
});
