// Daily nudge for organizers who created a paid-tier event but never paid.
// Calls rpc unpaid_event_nudge_candidates() (SQL decides who is due: unpaid,
// not free, at least a day old, event still ahead, not already nudged for that
// kind), emails each organizer once through Resend, and records the send in
// event_nudges so it can never repeat. Max two emails per event, ever.
// The pre_event email carries a one-time recovery discount (create_recovery_discount,
// recovery-discount-2026-12.sql); if that call fails the normal email is sent.
//
// Deploy: supabase functions deploy nudge-unpaid-events --project-ref <ref>
//   (verify_jwt stays ON, the default: do NOT pass --no-verify-jwt.)
// Secrets: RESEND_API_KEY, RESEND_FROM_EMAIL (see _shared/resend.ts);
//   NUDGE_REPLY_TO  address that receives replies (e.g. your support inbox).
//                   REQUIRED: if unset the function sends nothing, so a nudge
//                   can never go out with no one reading the replies.
//   ALLOWED_ORIGIN  first https value is used for the link (default site otherwise).
//   SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are auto-injected.
//
// Invoked ONLY by the pg_cron job in unpaid-event-nudges-2026-11.sql; the bearer
// token must equal the service role key. Browsers never call this (no CORS).
// Privacy: logs carry event ids and counts only, never emails or event names.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendEmail } from "../_shared/resend.ts";
import { siteOriginFrom } from "../_shared/siteOrigin.ts";
import { isAuthorized, redactEmails } from "../_shared/reconcilePaidEvents.ts";
import { buildNudgeEmail, type NudgeCandidate, type RecoveryOffer } from "../_shared/unpaidEventNudge.ts";

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const SEND_SPACING_MS = 600; // stay under Resend's ~2 requests/second default
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A 4xx (bad address, rejected content) can never succeed on retry, so its
// marker is kept: otherwise the same bad row is retried daily and, sorted
// first, starves everyone behind it. 429, 5xx and network errors are retried.
function isRetryable(message: string): boolean {
  const m = message.match(/\((\d{3})\)/);
  if (!m) return true;
  const status = Number(m[1]);
  return status === 429 || status >= 500;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// One-time recovery discount for the pre_event nudge only (recovery-discount-2026-12.sql).
// Any failure (or no row: already used/expired) means "send the normal email".
// Never logs the code.
async function createOffer(eventId: string): Promise<RecoveryOffer | null> {
  try {
    const { data, error } = await supabaseAdmin.rpc("create_recovery_discount", { p_event_id: eventId });
    if (error) throw new Error(error.code ?? "rpc error");
    const row = Array.isArray(data) ? data[0] : null;
    if (row && typeof row.code === "string" && typeof row.percent === "number" && typeof row.expires_at === "string") {
      return { code: row.code, percent: row.percent, expires_at: row.expires_at };
    }
  } catch (err) {
    console.error(`nudge-unpaid-events: no recovery discount for event ${eventId}:`, String((err as Error).message).slice(0, 100));
  }
  return null;
}

Deno.serve(async (req) => {
  if (!isAuthorized(req.headers.get("Authorization"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const replyTo = Deno.env.get("NUDGE_REPLY_TO");
  if (!replyTo) return json({ sent: 0, skipped: "NUDGE_REPLY_TO is not set" });

  const { data, error } = await supabaseAdmin.rpc("unpaid_event_nudge_candidates");
  if (error) {
    console.error("nudge-unpaid-events: candidate lookup failed:", error.message);
    return json({ error: "candidate lookup failed" }, 500);
  }

  const origin = siteOriginFrom(Deno.env.get("ALLOWED_ORIGIN"));
  let sent = 0;
  let failed = 0;

  for (const candidate of (data ?? []) as NudgeCandidate[]) {
    // Record first: if the insert collides the nudge already went out, and if
    // the send then fails we delete the row so tomorrow's run retries it.
    const { error: markError } = await supabaseAdmin
      .from("event_nudges")
      .insert({ event_id: candidate.event_id, kind: candidate.kind });
    if (markError) continue;

    if (sent + failed > 0) await sleep(SEND_SPACING_MS);
    try {
      const offer = candidate.kind === "pre_event" ? await createOffer(candidate.event_id) : null;
      const { subject, html } = buildNudgeEmail(candidate, origin, offer);
      await sendEmail({ to: candidate.owner_email, subject, html, replyTo });
      sent++;
    } catch (err) {
      failed++;
      const message = (err as Error).message;
      console.error(`nudge-unpaid-events: send failed for event ${candidate.event_id}:`, redactEmails(message).slice(0, 200));
      if (isRetryable(message)) {
        await supabaseAdmin.from("event_nudges").delete().eq("event_id", candidate.event_id).eq("kind", candidate.kind);
      }
    }
  }

  return json({ sent, failed }, failed > 0 && sent === 0 ? 500 : 200);
});
