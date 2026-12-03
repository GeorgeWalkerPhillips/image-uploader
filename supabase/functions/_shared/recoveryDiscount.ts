// Pure logic for the one-time recovery discount (no Deno/network, tested under
// Node: recoveryDiscount.test.ts). The database (event_discounts +
// recovery-discount-2026-12.sql) is the authority; this decides which charge
// amounts the payment paths will accept.
//
// SYNC POINT: discountedAmountCents mirrors public.recovery_discounted_amount_cents()
// in recovery-discount-2026-12.sql (whole-rand, round half up, min R1, max base).

/** Whole-rand price after `percent` off. Never below R1 (100c), never above `baseCents`. */
export function discountedAmountCents(baseCents: number, percent: number): number {
  if (!Number.isInteger(baseCents) || baseCents <= 0) throw new Error("invalid base amount");
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error("invalid percent");
  const rounded = Math.floor((baseCents * (100 - percent) + 5000) / 10000) * 100;
  return Math.max(Math.min(baseCents, 100), Math.min(baseCents, rounded));
}

export interface DiscountRow {
  percent: number;
  expires_at: string;
  redeemed_at: string | null;
}

/** One row of event_discount_reservations (one per Paystack reference). */
export interface ReservationRow {
  reference: string;
  amount_cents: number;
  reserved_at?: string | null;
}

/**
 * Is `chargedCents` an acceptable amount for a transaction `reference` on a tier
 * priced `priceCents`? Yes if it is the full price, or if ALL hold: the event's
 * discount row exists and is not redeemed; ANY of the event's reservations has this
 * exact reference and amount; the amount equals the server-computed discounted price;
 * and (when known) the reservation was made at or before expires_at.
 *
 * NOT identical to the SQL reconcile_paid_events_preview(), which runs on payments
 * that are ALREADY recorded: it ignores redeemed_at and reserved_at (see the header of
 * recovery-discount-2026-12.sql). This helper guards NEW charges.
 */
export function isAcceptableChargeAmount(input: {
  chargedCents: unknown;
  priceCents: number;
  reference: unknown;
  discount: DiscountRow | null | undefined;
  reservations: readonly ReservationRow[] | null | undefined;
}): boolean {
  const { chargedCents, priceCents, reference, discount, reservations } = input;
  if (typeof chargedCents !== "number" || !Number.isInteger(chargedCents)) return false;
  if (chargedCents === priceCents) return true;
  if (!discount || discount.redeemed_at) return false;
  if (typeof reference !== "string" || !reference) return false;
  const match = (reservations ?? []).find((r) => r.reference === reference && r.amount_cents === chargedCents);
  if (!match) return false;
  if (match.reserved_at) {
    const reservedAt = Date.parse(match.reserved_at);
    const expiresAt = Date.parse(discount.expires_at);
    if (!Number.isFinite(reservedAt) || !Number.isFinite(expiresAt) || reservedAt > expiresAt) return false;
  }
  try {
    return chargedCents === discountedAmountCents(priceCents, discount.percent);
  } catch {
    return false;
  }
}
