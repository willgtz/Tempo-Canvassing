// Supabase Edge Function: send-site-survey-email
//
// Sends one already-rendered site survey email through Resend. The
// templates live in the Next.js app (lib/site-surveys/email.ts); this
// function only holds the Resend key. Called server-side only, with the
// same shared secret as send-hic-email (HIC_EMAIL_WEBHOOK_SECRET) in the
// x-webhook-secret header.
//
// Secrets: RESEND_API_KEY, NOTIFICATION_FROM_EMAIL, HIC_EMAIL_WEBHOOK_SECRET
// (all already set for send-hic-email).

type RequestBody = { to: string; subject: string; html: string; text: string };

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const secret = Deno.env.get("HIC_EMAIL_WEBHOOK_SECRET");
  if (!secret || req.headers.get("x-webhook-secret") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  if (!body.to || !body.subject || !body.html) {
    return new Response("to, subject and html are required", { status: 400 });
  }

  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const fromEmail = Deno.env.get("NOTIFICATION_FROM_EMAIL");
  if (!resendApiKey || !fromEmail) {
    return new Response("RESEND_API_KEY or NOTIFICATION_FROM_EMAIL not set", { status: 500 });
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: fromEmail, to: body.to, subject: body.subject, html: body.html, text: body.text }),
  });
  if (!res.ok) {
    return new Response(`Resend request failed: ${res.status} ${await res.text()}`, { status: 502 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
});
