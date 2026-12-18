import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { closersOf, loadSettings } from "./server";
import { formatLongDay, formatRange, formatTime } from "./time";
import {
  emailEnabled,
  NEED_ACCESS_LABEL,
  STATUS_LABEL,
  SURVEY_COLUMNS,
  type EmailEvent,
  type NeedAccessReason,
  type RecipientType,
  type SiteSurvey,
} from "./types";

const COMPANY = { name: "Tempo Solar World", email: "help@temposolarworld.com", phone: "702-847-7288" };
const LOGO_URL = "https://www.fenixsun.com/email/logo.png";
const BRAND = { navy: "#0f2a4a", gold: "#f5a623", text: "#111827", muted: "#6b7280", border: "#e5e7eb", bg: "#f4f4f5" };

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function isPreviewDeployment(): boolean {
  return process.env.VERCEL_ENV !== "production";
}

function siteUrl(): string {
  if (process.env.VERCEL_ENV === "production") return "https://www.fenixsun.com";
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

type Rendered = { subject: string; html: string; text: string };

function wrap(title: string, rows: [string, string][], paragraphs: string[], footer: string, button?: { url: string; label: string }): string {
  const table = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 12px 6px 0;color:${BRAND.muted};font-size:14px;vertical-align:top;white-space:nowrap;">${esc(k)}</td>` +
        `<td style="padding:6px 0;color:${BRAND.text};font-size:14px;">${esc(v).replace(/\n/g, "<br>")}</td></tr>`
    )
    .join("");
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:${BRAND.text};">${esc(p)}</p>`).join("");
  const btn = button
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:18px 0;"><tr><td style="border-radius:6px;background:${BRAND.gold};"><a href="${esc(button.url)}" style="display:inline-block;padding:12px 26px;font-size:15px;font-weight:600;color:#1a1a1a;text-decoration:none;">${esc(button.label)}</a></td></tr></table>`
    : "";
  return `<!doctype html><html><body style="margin:0;padding:0;background:${BRAND.bg};">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${BRAND.bg};padding:24px 0;"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
<tr><td align="center" style="padding:20px 24px 12px;"><img src="${LOGO_URL}" width="180" alt="${COMPANY.name}" style="max-width:180px;height:auto;"></td></tr>
<tr><td style="height:4px;background:${BRAND.gold};"></td></tr>
<tr><td style="padding:24px;">
<h1 style="margin:0 0 16px;font-size:20px;color:${BRAND.navy};">${esc(title)}</h1>
${body}
<table role="presentation" cellspacing="0" cellpadding="0" style="margin:8px 0 4px;">${table}</table>
${btn}
</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid ${BRAND.border};font-size:12px;line-height:1.5;color:${BRAND.muted};">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}

function address(s: SiteSurvey): string {
  return [s.address_line, [s.city, s.state].filter(Boolean).join(", "), s.zip].filter(Boolean).join(" ").trim() || "Address on file";
}

function arrival(s: SiteSurvey): string {
  return `${formatLongDay(s.arrival_window_start)}, arrival between ${formatRange(s.arrival_window_start, s.arrival_window_end)}`;
}

const CUSTOMER_FOOTER = `Questions or need to change your appointment? Contact ${COMPANY.name} at <a href="mailto:${COMPANY.email}" style="color:${BRAND.navy};">${COMPANY.email}</a> or <a href="tel:${COMPANY.phone.replace(/-/g, "")}" style="color:${BRAND.navy};">${COMPANY.phone}</a>.`;

function renderCustomer(event: EmailEvent, s: SiteSurvey): Rendered {
  const name = s.customer_name?.split(" ")[0] || "there";
  const rows: [string, string][] = [
    ["When", arrival(s)],
    ["Address", address(s)],
  ];
  const contact = `Questions? Contact ${COMPANY.name} at ${COMPANY.email} or ${COMPANY.phone}.`;
  let subject: string;
  let title: string;
  let paragraphs: string[];
  switch (event) {
    case "scheduled":
      subject = "Your site survey is scheduled";
      title = "Your site survey is scheduled";
      paragraphs = [
        `Hi ${name},`,
        "Your solar site survey is booked. Our technician will arrive during the window below and the visit takes about an hour.",
      ];
      break;
    case "rescheduled":
      subject = "Your site survey has a new time";
      title = "Your site survey was rescheduled";
      paragraphs = [`Hi ${name},`, "Your solar site survey has a new time. Our technician will arrive during the window below."];
      break;
    case "canceled":
      subject = "Your site survey was canceled";
      title = "Your site survey was canceled";
      paragraphs = [`Hi ${name},`, "Your solar site survey below has been canceled. We'll reach out to set up a new time if needed."];
      break;
    case "completed":
      subject = "Your site survey is complete";
      title = "Thank you, your site survey is complete";
      paragraphs = [`Hi ${name},`, "Our technician has completed your site survey. Your project team will be in touch about next steps."];
      break;
    default: {
      const reason =
        s.status === "not_home"
          ? "our technician stopped by but wasn't able to reach anyone at home"
          : s.status === "need_access"
            ? `our technician needs access to finish the survey (${NEED_ACCESS_LABEL[(s.need_access_reason ?? "other") as NeedAccessReason]})`
            : "we weren't able to reach you";
      subject = "About your site survey";
      title = "We couldn't complete your site survey";
      paragraphs = [`Hi ${name},`, `We wanted to let you know ${reason}. We'll contact you to set up a new time.`];
    }
  }
  const html = wrap(title, rows, paragraphs, CUSTOMER_FOOTER);
  const text = [...paragraphs, ...rows.map(([k, v]) => `${k}: ${v}`), "", contact].join("\n");
  return { subject, html, text };
}

function renderInternal(
  event: EmailEvent,
  s: SiteSurvey,
  extra: { techName: string | null; closerName: string | null; latestNote: string | null }
): Rendered {
  const customer = s.customer_name || "Customer";
  const verb: Record<EmailEvent, string> = {
    scheduled: "scheduled",
    rescheduled: "rescheduled",
    canceled: "canceled",
    completed: "completed",
    disposition: `marked ${STATUS_LABEL[s.status]}`,
  };
  const subject = `Site survey ${verb[event]}: ${customer}`;
  const rows: [string, string][] = [
    ["Customer", customer],
    ["Address", address(s)],
    ["Phone", s.customer_phone || "—"],
    ["Survey", `${formatLongDay(s.scheduled_start)}, ${formatTime(s.scheduled_start)}–${formatTime(s.scheduled_end)}`],
    ["Customer window", formatRange(s.arrival_window_start, s.arrival_window_end)],
    ["Status", STATUS_LABEL[s.status] + (s.status === "need_access" && s.need_access_reason ? ` (${NEED_ACCESS_LABEL[s.need_access_reason]})` : "")],
    ["Closer", extra.closerName || (s.appointment_id ? "—" : "Unlinked survey")],
    ["Technician", extra.techName || "—"],
  ];
  if (extra.latestNote) rows.push(["Latest note", extra.latestNote]);
  const url = `${siteUrl()}/site-surveys?survey=${s.id}`;
  const paragraphs = [`The site survey for ${customer} was ${verb[event]}.`];
  const html = wrap(subject, rows, paragraphs, "Sent by Fenix.", { url, label: "Open in Fenix" });
  const text = [...paragraphs, ...rows.map(([k, v]) => `${k}: ${v}`), "", url].join("\n");
  return { subject, html, text };
}

async function sendViaEdgeFunction(to: string, rendered: Rendered): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const secret = process.env.HIC_EMAIL_WEBHOOK_SECRET;
  if (!supabaseUrl || !anonKey || !secret) return { ok: false, error: "Email isn't configured on the server." };
  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/send-site-survey-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${anonKey}`, "x-webhook-secret": secret },
      body: JSON.stringify({ to, ...rendered }),
    });
    if (!res.ok) return { ok: false, error: `Provider error ${res.status}: ${(await res.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Send failed" };
  }
}

// Emails the customer, the closer(s) and the tech about a survey event,
// logging every attempt. Never throws: the booking is already saved.
export async function notifySurveyEvent(
  surveyId: string,
  event: EmailEvent,
  opts: { actorId: string | null; ignoreToggles?: boolean } = { actorId: null }
): Promise<void> {
  const admin = createAdminClient();
  try {
    const [{ data: survey }, settings] = await Promise.all([
      admin.from("site_surveys").select(SURVEY_COLUMNS).eq("id", surveyId).single(),
      loadSettings(admin),
    ]);
    if (!survey) return;
    const s = survey as SiteSurvey;
    const [{ data: tech }, closers, { data: note }] = await Promise.all([
      admin.from("profiles").select("full_name, email").eq("id", s.technician_id).maybeSingle(),
      s.appointment_id ? closersOf(admin, s.appointment_id) : Promise.resolve([]),
      admin.from("site_survey_notes").select("body").eq("survey_id", s.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const extra = { techName: tech?.full_name ?? null, closerName: closers.map((c) => c.full_name).join(", ") || null, latestNote: note?.body || null };

    const recipients: { type: RecipientType; email: string | null; missing: string }[] = [
      { type: "customer", email: s.customer_email, missing: "no email on file" },
      ...(closers.length
        ? closers.map((c) => ({ type: "rep" as const, email: c.email, missing: "rep has no email" }))
        : [{ type: "rep" as const, email: null, missing: s.appointment_id ? "no closer assigned" : "unlinked survey has no rep" }]),
      { type: "tech", email: tech?.email ?? null, missing: "tech has no email" },
    ];

    const preview = isPreviewDeployment();
    for (const r of recipients) {
      const base = { survey_id: s.id, event, recipient_type: r.type, recipient_email: r.email, sent_by: opts.actorId };
      if (!opts.ignoreToggles && !emailEnabled(settings.email_toggles, event, r.type)) {
        await admin.from("site_survey_email_log").insert({ ...base, status: "skipped", reason: "turned off in settings" });
        continue;
      }
      if (!r.email) {
        await admin.from("site_survey_email_log").insert({ ...base, status: "skipped", reason: r.missing });
        continue;
      }
      let to = r.email;
      let rendered = r.type === "customer" ? renderCustomer(event, s) : renderInternal(event, s, extra);
      let previewNote = "";
      if (preview) {
        if (!settings.preview_test_email) {
          await admin.from("site_survey_email_log").insert({ ...base, status: "skipped", reason: "preview: no test inbox set in Site Survey Settings" });
          continue;
        }
        to = settings.preview_test_email;
        rendered = { ...rendered, subject: `[Preview → ${r.type}: ${r.email}] ${rendered.subject}` };
        previewNote = ` (preview: sent to ${to})`;
      }
      const result = await sendViaEdgeFunction(to, rendered);
      await admin.from("site_survey_email_log").insert(
        result.ok ? { ...base, status: "sent", reason: previewNote ? previewNote.trim() : null } : { ...base, status: "failed", reason: result.error }
      );
    }
  } catch (err) {
    console.error("notifySurveyEvent failed", err);
  }
}

