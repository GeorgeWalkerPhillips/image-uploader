// Tests for the recovery discount maths and acceptable-amount rules, plus the
// applyPaystackPayment integration, reconcile classification and the
// pre_event/day1 nudge wording. No Deno/network: esbuild into Node + in-memory
// fakes. Fictional data only.
//
//   npx esbuild supabase/functions/_shared/recoveryDiscount.test.ts --bundle \
//     --platform=node --format=esm --outfile=/tmp/recoveryDiscount.test.mjs \
//     && node --test /tmp/recoveryDiscount.test.mjs

import "./denoShim.testutil.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { discountedAmountCents, isAcceptableChargeAmount, type DiscountRow } from "./recoveryDiscount";
import { applyPaystackPayment, TIER_CONFIG } from "./paystackPayment";
import { classifyPayment } from "./reconcilePaidEvents";
import { buildNudgeEmail, type NudgeCandidate } from "./unpaidEventNudge";

// ---- maths -------------------------------------------------------------------

test("discountedAmountCents: whole-rand result for each tier at 10%", () => {
  assert.equal(discountedAmountCents(17900, 10), 16100);
  assert.equal(discountedAmountCents(39900, 10), 35900);
  assert.equal(discountedAmountCents(99900, 10), 89900);
});

test("discountedAmountCents: rounds half up to the rand, floors at R1, never above base", () => {
  assert.equal(discountedAmountCents(10050, 10), 9000); // 90.45 rand -> R90
  assert.equal(discountedAmountCents(10100, 50), 5100); // 50.5 rand -> R51 (half up)
  assert.equal(discountedAmountCents(150, 90), 100);    // would be R0.15 -> floor R1
  assert.equal(discountedAmountCents(100, 20), 100);
  assert.equal(discountedAmountCents(50, 10), 50);      // base below R1: never above base
  assert.equal(discountedAmountCents(17900, 0), 17900); // never above base
  for (const base of [17900, 39900, 99900]) {
    for (let p = 1; p <= 20; p++) {
      const d = discountedAmountCents(base, p);
      assert.ok(d >= 100 && d <= base && d % 100 === 0 && Number.isInteger(d));
    }
  }
});

test("discountedAmountCents rejects invalid input", () => {
  assert.throws(() => discountedAmountCents(0, 10));
  assert.throws(() => discountedAmountCents(100.5, 10));
  assert.throws(() => discountedAmountCents(17900, -1));
  assert.throws(() => discountedAmountCents(17900, 101));
  assert.throws(() => discountedAmountCents(17900, 10.5));
});

// ---- acceptable amount ------------------------------------------------------------

const REF = "cbv-00000000-0000-4000-8000-0000000000e1-abc123";
const PRICE = 39900;
const goodRow = (over: Partial<DiscountRow> = {}): DiscountRow => ({
  percent: 10,
  expires_at: "2099-01-01T00:00:00Z",
  reserved_reference: REF,
  reserved_amount_cents: 35900,
  reserved_at: "2026-12-01T00:00:00Z",
  redeemed_at: null,
  ...over,
});
const ok = (over: Partial<Parameters<typeof isAcceptableChargeAmount>[0]> = {}) =>
  isAcceptableChargeAmount({ chargedCents: 35900, priceCents: PRICE, reference: REF, discount: goodRow(), ...over });

test("acceptable: a matching reservation is accepted", () => assert.equal(ok(), true));

test("acceptable: full price is always accepted, with or without a discount row", () => {
  assert.equal(ok({ chargedCents: PRICE, discount: null }), true);
  assert.equal(ok({ chargedCents: PRICE, discount: goodRow({ redeemed_at: "2026-12-02T00:00:00Z" }) }), true);
});

test("acceptable: no discount row means only full price", () => {
  assert.equal(ok({ discount: null }), false);
  assert.equal(ok({ discount: undefined }), false);
});

test("acceptable: forged amounts are refused", () => {
  assert.equal(ok({ chargedCents: 100 }), false);
  assert.equal(ok({ chargedCents: 35901 }), false);
  assert.equal(ok({ chargedCents: 30000, discount: goodRow({ reserved_amount_cents: 30000 }) }), false); // reserved != computed
  assert.equal(ok({ chargedCents: "35900" }), false);
  assert.equal(ok({ chargedCents: 35900.5 }), false);
  assert.equal(ok({ discount: goodRow({ percent: 20 }) }), false); // reservation does not match the row's percent
});

test("acceptable: wrong reference is refused", () => {
  assert.equal(ok({ reference: "cbv-other-ref" }), false);
  assert.equal(ok({ reference: undefined }), false);
  assert.equal(ok({ discount: goodRow({ reserved_reference: null }) }), false);
});

test("acceptable: expired reservation is refused, one made before expiry is honoured later", () => {
  assert.equal(ok({ discount: goodRow({ expires_at: "2026-12-01T00:00:00Z", reserved_at: "2026-12-02T00:00:00Z" }) }), false);
  assert.equal(ok({ discount: goodRow({ expires_at: "2026-12-02T00:00:00Z", reserved_at: "2026-12-01T23:59:00Z" }) }), true);
});

test("acceptable: already redeemed is refused", () => {
  assert.equal(ok({ discount: goodRow({ redeemed_at: "2026-12-02T00:00:00Z" }) }), false);
});

// ---- applyPaystackPayment integration -----------------------------------------------

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const EVT = "00000000-0000-4000-8000-0000000000e1";
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function makeDb(discount: Row | null) {
  const t: Record<string, Row[]> = {
    events: [{ id: EVT, name: "Test Event", tier: "growth", created_by: OWNER, is_paid: false, start_date: "2026-12-20", end_date: "2026-12-21" }],
    payments: [],
    user_profiles: [{ id: OWNER, email: "owner@example.test", full_name: "Test Owner" }],
    event_discounts: discount ? [{ event_id: EVT, ...discount }] : [],
    wedding_planner_entitlements: [],
    error_logs: [],
  };
  const rpcCalls: Row[] = [];
  const client = {
    rpc: async (name: string, args: Row) => {
      rpcCalls.push({ name, args });
      if (name === "redeem_recovery_discount") {
        const r = t.event_discounts.find((d) => d.event_id === args.p_event_id && d.reserved_reference === args.p_reference && !d.redeemed_at);
        if (r) r.redeemed_at = "2026-12-03T00:00:00Z";
      }
      return { data: null, error: null };
    },
    from(table: string) {
      const filters: [string, unknown][] = [];
      let op: "select" | "update" = "select";
      let patch: Row = {};
      const matched = () => t[table].filter((r) => filters.every(([k, v]) => r[k] === v));
      const q: Row = {
        select() { return q; },
        eq(k: string, v: unknown) { filters.push([k, v]); return q; },
        maybeSingle: async () => ({ data: matched()[0] ?? null, error: null }),
        single: async () => ({ data: matched()[0] ?? null, error: null }),
        update(p: Row) { op = "update"; patch = p; return q; },
        insert: async (row: Row) => {
          if (table === "payments" && t.payments.some((r) => r.payment_reference === row.payment_reference)) return { error: { code: "23505" } };
          t[table].push({ ...row });
          return { error: null };
        },
        then(resolve: (v: Row) => void) {
          if (op === "update") {
            const rows = matched();
            rows.forEach((r) => Object.assign(r, patch));
            resolve({ data: rows.map((r) => ({ id: r.id })), error: null });
          } else resolve({ data: matched(), error: null });
        },
      };
      return q;
    },
  };
  return { t, client, rpcCalls };
}

function quietFetch() {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
  return () => { globalThis.fetch = orig; };
}

const txn = (amount: number, reference = REF) => ({ reference, status: "success", currency: "ZAR", amount, metadata: {} });
const reserved = (over: Row = {}) => ({ percent: 10, expires_at: "2099-01-01T00:00:00Z", reserved_reference: REF, reserved_amount_cents: 35900, reserved_at: "2026-12-01T00:00:00Z", redeemed_at: null, ...over });

test("apply: reserved discounted charge unlocks the event, records the payment and redeems", async () => {
  const restore = quietFetch();
  try {
    const { t, client, rpcCalls } = makeDb(reserved());
    const r = await applyPaystackPayment(client, EVT, txn(35900));
    assert.deepEqual(r, { ok: true, alreadyPaid: false, tier: "growth" });
    assert.equal(t.events[0].is_paid, true);
    assert.equal(t.payments[0].amount_cents, 35900);
    assert.deepEqual(rpcCalls, [{ name: "redeem_recovery_discount", args: { p_event_id: EVT, p_reference: REF } }]);
    // replay after redemption stays idempotent (payment already recorded)
    const again = await applyPaystackPayment(client, EVT, txn(35900));
    assert.deepEqual(again, { ok: true, alreadyPaid: true, tier: "growth" });
  } finally { restore(); }
});

test("apply: full price still works and never redeems or reads discounts", async () => {
  const restore = quietFetch();
  try {
    const { t, client, rpcCalls } = makeDb(null);
    delete (t as Row).event_discounts; // a full-price payment must not touch the table at all
    const r = await applyPaystackPayment(client, EVT, txn(TIER_CONFIG.growth.amountCents));
    assert.equal(r.ok, true);
    assert.equal(rpcCalls.length, 0);
  } finally { restore(); }
});

test("apply: forged, wrong-reference, expired, redeemed and missing-row charges fail with the usual mismatch error", async () => {
  const restore = quietFetch();
  try {
    const cases: [string, Row | null, number, string][] = [
      ["forged amount", reserved(), 10000, REF],
      ["wrong reference", reserved(), 35900, "cbv-someone-else"],
      ["expired", reserved({ expires_at: "2026-11-01T00:00:00Z" }), 35900, REF],
      ["redeemed", reserved({ redeemed_at: "2026-12-02T00:00:00Z" }), 35900, REF],
      ["no row", null, 35900, REF],
    ];
    for (const [label, row, amount, ref] of cases) {
      const { t, client } = makeDb(row);
      const r = await applyPaystackPayment(client, EVT, txn(amount, ref));
      assert.equal(r.ok, false, label);
      if (!r.ok) {
        assert.equal(r.status, 400, label);
        assert.match(r.error, /Amount mismatch for event .* \(growth\): charged \d+, expected 39900/, label);
      }
      assert.equal(t.events[0].is_paid, false, label);
      assert.equal(t.payments.length, 0, label);
    }
  } finally { restore(); }
});

// ---- reconcile classification ---------------------------------------------------------

test("reconcile classification accepts only a matching reserved discount amount", () => {
  const base = { tier: "growth", amountCents: 35900, currency: "ZAR", paymentUserId: OWNER, eventOwnerId: OWNER, paymentReference: REF };
  const d = { percent: 10, reservedReference: REF, reservedAmountCents: 35900 };
  assert.equal(classifyPayment({ ...base, reservedDiscount: d }).verdict, "fixable");
  assert.equal(classifyPayment(base).verdict, "needs_manual_review");
  assert.equal(classifyPayment({ ...base, reservedDiscount: { ...d, reservedReference: "other" } }).verdict, "needs_manual_review");
  assert.equal(classifyPayment({ ...base, reservedDiscount: { ...d, reservedAmountCents: 30000 } }).verdict, "needs_manual_review");
  assert.equal(classifyPayment({ ...base, amountCents: 30000, reservedDiscount: { ...d, reservedAmountCents: 30000 } }).verdict, "needs_manual_review");
  assert.equal(classifyPayment({ ...base, tier: "free", reservedDiscount: d }).verdict, "needs_manual_review");
});

// ---- nudge wording --------------------------------------------------------------------

const cand: NudgeCandidate = {
  event_id: EVT, event_name: "Sam & Alex", tier: "growth", start_date: "2026-12-29T00:00:00Z",
  owner_email: "organizer@example.com", kind: "pre_event",
};
const offer = { code: "a".repeat(32), percent: 10, expires_at: "2026-12-10T10:00:00Z" };

test("pre_event with an offer: plain 10% wording, date, discounted price, deep link", () => {
  const { subject, html } = buildNudgeEmail(cand, "https://valere.co.za", offer);
  assert.match(subject, /10% off/);
  assert.match(html, /10% off, valid until 10 December 2026/);
  assert.match(html, /R359/);
  assert.match(html, /instead of R399/);
  assert.ok(html.includes(`https://valere.co.za/admin?event=${EVT}&amp;code=${offer.code}`));
});

test("pre_event without an offer is the normal email", () => {
  const { subject, html } = buildNudgeEmail(cand, "https://valere.co.za");
  assert.doesNotMatch(subject + html, /% off|code=/);
  assert.match(html, /R399/);
  assert.ok(html.includes('href="https://valere.co.za/admin"'));
});

test("day1 never carries a discount, even if an offer is passed", () => {
  const { subject, html } = buildNudgeEmail({ ...cand, kind: "day1" }, "https://valere.co.za", offer);
  assert.doesNotMatch(subject + html, /% off|discount|valid until|code=|R359/i);
  assert.match(html, /R399/);
  assert.ok(html.includes('href="https://valere.co.za/admin"'));
});
