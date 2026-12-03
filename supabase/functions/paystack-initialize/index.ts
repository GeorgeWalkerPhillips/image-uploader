// Paystack "Standard" hosted-checkout flow: initializes the transaction
// server-side (recomputing the amount from the tier key, never trusting
// the client-supplied amount) and returns an authorization_url — the
// browser just redirects there and back. No client-side Paystack SDK or
// public key needed at all.
//
// Deploy: supabase functions deploy paystack-initialize --project-ref <ref>
// Secrets required (Supabase Dashboard -> Edge Functions -> Secrets, or
// `supabase secrets set`): PAYSTACK_SECRET_KEY, ALLOWED_ORIGIN.
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are
// auto-injected by Supabase for Edge Functions — no need to set them yourself.
// The service role is used ONLY to validate/reserve an optional one-time
// recovery `discountCode` (recovery-discount-2026-12.sql), after the caller has
// been authenticated and shown to own the event. The amount is always computed
// here from the tier price and the row's percent, never taken from the client.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeadersFor } from "../_shared/cors.ts";
import { TIER_CONFIG, buildReference } from "../_shared/paystackPayment.ts";
import { discountedAmountCents } from "../_shared/recoveryDiscount.ts";

Deno.serve(async (req) => {
  const corsHeaders = corsHeadersFor(req);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Runs as the calling user (not service role) — forwarding their JWT
    // means auth.uid() and RLS apply normally, so the ownership check below
    // is real enforcement, not just a courtesy check. This also closes off
    // an unauthenticated/anonymous caller from hitting Paystack's API at
    // all: previously this endpoint accepted any eventId/userId the client
    // sent with no verification that the caller actually owned that event,
    // so anyone could trigger a Paystack transaction-initialize call
    // (against arbitrary event/user ids) with nothing but the public anon
    // key.
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } }
    );

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Not authenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { eventId, eventName, tier, discountCode } = await req.json();
    // userId and email always come from the verified session now, never
    // from the client-supplied body.
    const userId = user.id;
    const email = user.email;

    // Paystack amounts are in the smallest currency unit (cents for ZAR).
    const fullAmount = TIER_CONFIG[tier]?.amountCents;
    if (!fullAmount) {
      throw new Error(`Unknown or free tier: ${tier}`);
    }
    if (!email) {
      throw new Error("Paystack requires an email to initialize a transaction");
    }

    const { data: event, error: eventError } = await supabase
      .from("events")
      .select("id, created_by, is_paid, tier")
      .eq("id", eventId)
      .single();

    // RLS already scopes this select to events the caller owns or has
    // joined, but an explicit ownership check keeps this endpoint from ever
    // initializing a charge tied to an event that isn't the caller's,
    // regardless of what RLS policy exists today or later.
    if (eventError || !event || event.created_by !== userId) {
      return new Response(JSON.stringify({ error: "Event not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (event.is_paid) {
      return new Response(JSON.stringify({ error: "This event is already paid for" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (event.tier !== tier) {
      throw new Error("Tier does not match this event's tier");
    }

    const reference = buildReference(eventId);
    let amount: number = fullAmount;
    let discountMeta: Record<string, unknown> = {};

    if (discountCode !== undefined && discountCode !== null && discountCode !== "") {
      const invalid = () =>
        new Response(
          JSON.stringify({ error: "This discount code is invalid, expired or already used", code: "invalid_discount" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      if (typeof discountCode !== "string" || !/^[0-9a-f]{32,128}$/i.test(discountCode)) return invalid();

      // Service role: only for the two discount RPCs (service_role-only functions).
      const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      const { data: found, error: findError } = await admin.rpc("get_recovery_discount", {
        p_event_id: eventId,
        p_code: discountCode,
      });
      if (findError) throw new Error("Could not check the discount code");
      const percent = Array.isArray(found) ? found[0]?.percent : undefined;
      if (typeof percent !== "number") return invalid();

      const discounted = discountedAmountCents(fullAmount, percent);
      const { data: reserved, error: reserveError } = await admin.rpc("reserve_recovery_discount", {
        p_event_id: eventId,
        p_code: discountCode,
        p_reference: reference,
        p_amount_cents: discounted,
      });
      if (reserveError) throw new Error("Could not apply the discount code");
      if (!Array.isArray(reserved) || reserved.length === 0) return invalid();

      amount = discounted;
      discountMeta = { discountCode, discountPercent: percent, expectedAmountCents: discounted };
    }

    const response = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("PAYSTACK_SECRET_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        amount,
        currency: "ZAR",
        // Our own reference embeds the event id, so a transaction can still
        // be tied to its event if Paystack ever drops the metadata block.
        reference,
        // Paystack appends ?reference=...&trxref=... to this on return.
        callback_url: `${req.headers.get("origin")}/admin?payment=success&event=${eventId}`,
        metadata: {
          eventId,
          userId,
          tier,
          eventName,
          ...discountMeta,
        },
      }),
    });

    const result = await response.json();

    if (!result.status) {
      throw new Error(result.message || "Paystack initialize failed");
    }

    return new Response(
      JSON.stringify({
        authorization_url: result.data.authorization_url,
        reference: result.data.reference,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 400,
    });
  }
});
