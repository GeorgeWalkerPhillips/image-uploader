// Tests for the unpaid-event nudge email wording. No Deno/network: bundled with esbuild
// into Node, run with the built-in runner. All data is fictional.
//
//   npx esbuild supabase/functions/_shared/unpaidEventNudge.test.ts --bundle \
//     --platform=node --format=esm --outfile=/tmp/unpaidEventNudge.test.mjs \
//     && node --test /tmp/unpaidEventNudge.test.mjs

import "./denoShim.testutil.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNudgeEmail, formatRand, formatEventDate, type NudgeCandidate } from "./unpaidEventNudge";

const base: NudgeCandidate = {
  event_id: "00000000-0000-4000-8000-0000000000e1",
  event_name: "Sam & Alex",
  tier: "unlimited",
  start_date: "2026-12-29T00:00:00Z",
  owner_email: "organizer@example.com",
  kind: "day1",
};

test("day1 email names the plan, price and event, and links to /admin", () => {
  const { subject, html } = buildNudgeEmail(base, "https://valere.co.za");
  assert.match(subject, /one step left/i);
  assert.match(html, /The Whole Reel/);
  assert.match(html, /R999/);
  assert.match(html, /Sam &amp; Alex/);
  assert.match(html, /https:\/\/valere\.co\.za\/admin/);
  assert.match(html, /reply/i);
});

test("the Wedding Planner line appears only for the bundle tier", () => {
  assert.match(buildNudgeEmail(base, "https://x.test").html, /Wedding Planner/);
  const growth = buildNudgeEmail({ ...base, tier: "growth" }, "https://x.test").html;
  assert.doesNotMatch(growth, /Wedding Planner/);
  assert.match(growth, /R399/);
});

test("pre_event email uses its own subject and wording", () => {
  const { subject, html } = buildNudgeEmail({ ...base, kind: "pre_event" }, "https://x.test");
  assert.match(subject, /coming up/i);
  assert.match(html, /won't let guests in/);
});

test("event names are HTML-escaped", () => {
  const { html } = buildNudgeEmail({ ...base, event_name: "<script>x</script>" }, "https://x.test");
  assert.doesNotMatch(html, /<script>x/);
  assert.match(html, /&lt;script&gt;/);
});

test("formatters", () => {
  assert.equal(formatRand(99900), "R999");
  assert.equal(formatEventDate(null), "your event");
  assert.equal(formatEventDate("not a date"), "your event");
  assert.match(formatEventDate("2026-12-29T00:00:00Z"), /2026/);
});

test("the footer names the sender and how to stop", () => {
  const { html } = buildNudgeEmail(base, "https://x.test");
  assert.match(html, /Valere is sending you this/);
  assert.match(html, /stop/i);
});

test("plan names match the names customers see on the site (src/services/pricingTiers.js)", () => {
  const expected: Record<string, string> = { starter: "Gathering", growth: "Big Day", unlimited: "The Whole Reel" };
  for (const [tier, name] of Object.entries(expected)) {
    const { html } = buildNudgeEmail({ ...base, tier }, "https://valere.co.za");
    assert.ok(html.includes(name), `${tier} email should say ${name}`);
  }
});
