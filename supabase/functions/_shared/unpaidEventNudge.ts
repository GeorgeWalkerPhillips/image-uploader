// Pure logic for nudge-unpaid-events: choose the wording for an organizer who
// created a paid-tier event but has not paid yet. No Deno, network or Supabase
// here so it can be tested in Node (see unpaidEventNudge.test.ts).
//
// At most two emails per event ever: "day1" (about a day after creating it) and
// "pre_event" (within 7 days of the event). Both stop the moment the event is
// paid. The recipient is the event's own organizer, writing about their own
// unpaid order, and every email says how to stop them (reply "stop").

import { TIER_CONFIG, BUNDLE_TIER } from "./paystackPayment.ts";
import { escapeHtml } from "./reconcilePaidEvents.ts";
import { discountedAmountCents } from "./recoveryDiscount.ts";
import { wrapEmail, emailHeading, emailButton, emailFootnote } from "./emailTemplate.ts";

export type NudgeKind = "day1" | "pre_event";

export interface NudgeCandidate {
  event_id: string;
  event_name: string;
  tier: string;
  start_date: string | null;
  owner_email: string;
  kind: NudgeKind;
}

/** The one-time recovery offer attached to a pre_event nudge (from create_recovery_discount). */
export interface RecoveryOffer {
  code: string;
  percent: number;
  expires_at: string;
}

export const TIER_LABELS: Record<string, string> = {
  starter: "Gathering",
  growth: "Big Day",
  unlimited: "The Whole Reel",
};

export function formatRand(cents: number): string {
  return `R${Math.round(cents / 100)}`;
}

export function formatEventDate(iso: string | null | undefined): string {
  if (!iso) return "your event";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "your event";
  return d.toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });
}

export function nudgeSubject(c: NudgeCandidate, offer?: RecoveryOffer | null): string {
  if (c.kind === "pre_event" && offer) return `${offer.percent}% off to put your photo link live — your event is coming up`;
  return c.kind === "pre_event"
    ? "Your photo link isn't live yet — your event is coming up"
    : "Your Valere event is ready — one step left";
}

// `offer` is honoured for pre_event only; day1 never carries a discount.
export function buildNudgeEmail(
  c: NudgeCandidate,
  siteOrigin: string,
  offerIn?: RecoveryOffer | null
): { subject: string; html: string } {
  const offer = c.kind === "pre_event" && offerIn && TIER_CONFIG[c.tier] ? offerIn : null;
  const config = TIER_CONFIG[c.tier];
  const label = TIER_LABELS[c.tier] ?? c.tier;
  const name = escapeHtml(c.event_name);
  const when = escapeHtml(formatEventDate(c.start_date));
  const price = config ? formatRand(config.amountCents) : "";
  const discounted = offer && config ? discountedAmountCents(config.amountCents, offer.percent) : null;
  const offerLine = offer && discounted !== null
    ? `<p style="margin:0 0 16px;"><strong>${offer.percent}% off, valid until ${escapeHtml(formatEventDate(offer.expires_at))}.</strong> Pay ${formatRand(discounted)} instead of ${price}, one time only.</p>`
    : "";
  const buttonUrl = offer
    ? `${siteOrigin}/admin?event=${encodeURIComponent(c.event_id)}&amp;code=${encodeURIComponent(offer.code)}`
    : `${siteOrigin}/admin`;
  const bundleLine = c.tier === BUNDLE_TIER
    ? `<p style="margin:0 0 16px;">${escapeHtml(label)} also includes the Wedding Planner at no extra cost.</p>`
    : "";

  const intro = c.kind === "pre_event"
    ? `<p style="margin:0 0 16px;"><strong>${name}</strong> is on ${when}, and its photo link won't let guests in until the event is paid for. It takes about a minute.</p>`
    : `<p style="margin:0 0 16px;">You set up <strong>${name}</strong> (${when}), but it isn't live yet. Once it's paid for, your QR code and link start working and guests can add photos straight from their phones, with no app and no sign-up.</p>`;

  const html = wrapEmail(`
    ${emailHeading(c.kind === "pre_event" ? "Don't miss the photos" : "One step left")}
    ${intro}
    <p style="margin:0 0 16px;">Your plan: <strong>${escapeHtml(label)}</strong>${
      discounted !== null ? ` &middot; one-time ${formatRand(discounted)}` : price ? ` &middot; one-time ${price}` : ""
    }. No subscription.</p>
    ${offerLine}
    ${bundleLine}
    ${emailButton(buttonUrl, "Finish setting up")}
    <p style="margin:0;">If something stopped you at checkout, or you'd like a different plan, just reply to this email and we'll sort it out.</p>
    ${emailFootnote("Valere is sending you this because you created this event on Valere and it hasn't been paid for yet. Reply &ldquo;stop&rdquo; and we won't email you about it again.")}
  `);

  return { subject: nudgeSubject(c, offer), html };
}
