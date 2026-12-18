import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Refreshes the Supabase auth session cookie on every request so Server
// Components always see a valid (non-expired) session. Runs in `proxy.ts`
// (Next.js 16 renamed `middleware.ts` -> `proxy.ts`).
export async function updateSession(request: NextRequest) {
  // The path, for server code that needs it (the site survey tech's
  // lockdown in lib/auth/session.ts).
  // x-auth-verified: "1" only when the Auth server confirmed the session
  // just now. lib/auth/core.ts then trusts a locally verified token;
  // otherwise (Auth unreachable, no session) it asks the Auth server again.
  // Both headers are always overwritten, so a client can't supply them.
  let verified = "0";
  let cookiesSet: { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] }[] = [];
  const forward = () => {
    const headers = new Headers(request.headers);
    headers.set("x-pathname", request.nextUrl.pathname);
    headers.set("x-auth-verified", verified);
    const res = NextResponse.next({ request: { headers } });
    cookiesSet.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
    return res;
  };

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          cookiesSet = cookiesToSet;
        },
      },
    }
  );

  // Asks the Supabase Auth server about the session (not just the local
  // cookie): refreshes an expiring token, and clears the cookies of a
  // signed-out/revoked session so it never reaches the app.
  const { data, error } = await supabase.auth.getUser();
  verified = !error && data.user ? "1" : "0";

  return forward();
}
