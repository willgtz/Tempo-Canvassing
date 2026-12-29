import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

// Nightly lead aging (vercel.json, ~2am Pacific): New Homeowner leads
// 90-180 days old become Enfin Pin, 181+ become Aged Lead. All the rules
// live in the database function run_lead_aging
// (scripts/migrations/2026-12-28-lead-aging.sql), which only the service
// role can call. Same CRON_SECRET check as the other cron routes.
export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await createAdminClient().rpc("run_lead_aging", { dry_run: false });
  if (error) {
    console.error("lead aging failed", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const row = (Array.isArray(data) ? data[0] : data) as { to_enfin_pin: number; to_aged_lead: number } | null;
  return NextResponse.json({ ok: true, toEnfinPin: row?.to_enfin_pin ?? 0, toAgedLead: row?.to_aged_lead ?? 0 });
}
