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
  reserved_reference: string | null;
  reserved_amount_cents: number | null;
  reserved_at?: string | null;
  redeemed_at: string | null;
}

/**
 * Is `chargedCents` an acceptable amount for a transaction `reference` on a tier
 * priced `priceCents`? Yes if it is the full price, or it exactly matches a live
 * reservation: row not redeemed, reserved for THIS reference, reserved amount equal
 * to the charge, and the charge equal to the server-computed discounted price.
 * A reservation made after the code's expiry is never accepted (the code could not
 * have been reserved then); one made before it is still honoured when Paystack
 * confirms later.
 */
export function isAcceptableChargeAmount(input: {
  chargedCents: unknown;
  priceCents: number;
  reference: unknown;
  discount: DiscountRow | null | undefined;
}): boolean {
  const { chargedCents, priceCents, reference, discount } = input;
  if (typeof chargedCents !== "number" || !Number.isInteger(chargedCents)) return false;
  if (chargedCents === priceCents) return true;
  if (!discount || discount.redeemed_at) return false;
  if (typeof reference !== "string" || !reference) return false;
  if (discount.reserved_reference !== reference) return false;
  if (discount.reserved_amount_cents !== chargedCents) return false;
  if (discount.reserved_at) {
    const reservedAt = Date.parse(discount.reserved_at);
    const expiresAt = Date.parse(discount.expires_at);
    if (!Number.isFinite(reservedAt) || !Number.isFinite(expiresAt) || reservedAt > expiresAt) return false;
  }
  try {
    return chargedCents === discountedAmountCents(priceCents, discount.percent);
  } catch {
    return false;
  }
}
