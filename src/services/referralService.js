import { supabase } from '../supabaseClient';
import { clearReferralCode, getReferralCode } from '../utils/referralCode';

// Thin wrappers over the referral RPCs. Everything that matters (who is a
// partner, whether a code is real, what a commission is) is enforced in the
// database; nothing here grants anything. Reads fail closed: on any error the
// caller gets "no partner" / an empty summary, never a guess.

export const EMPTY_SUMMARY = Object.freeze({
  referred_events: 0,
  paid_events: 0,
  commission_owed_cents: 0,
  commission_paid_cents: 0,
  recent: [],
});

const int = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);

// Postgres functions returning a row may come back as an object or a 1-row array.
const one = (data) => (Array.isArray(data) ? data[0] ?? null : data ?? null);

const normalizePartner = (row) => {
  if (!row || typeof row !== 'object' || !row.id) return null;
  return {
    id: row.id,
    display_name: String(row.display_name ?? ''),
    code: typeof row.code === 'string' ? row.code : null,
    status: row.status,
    commission_bps: int(row.commission_bps),
  };
};

const friendlyApplyError = (error) => {
  const msg = String(error?.message || '');
  if (/already|duplicate|unique/i.test(msg)) return 'You have already applied. We will be in touch.';
  if (/not authenticated|not_allowed|jwt|permission|anonymous/i.test(msg)) return 'Please sign in with your account to apply.';
  if (/email/i.test(msg)) return 'Please enter a valid contact email.';
  if (/name/i.test(msg)) return 'Please enter your name or business name.';
  return 'We could not submit your application. Please try again.';
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const validateApplication = (displayName, contactEmail) => {
  const name = String(displayName || '').trim();
  const email = String(contactEmail || '').trim();
  if (name.length < 2 || name.length > 80) return 'Please enter your name or business name (2 to 80 characters).';
  if (!EMAIL_RE.test(email) || email.length > 254) return 'Please enter a valid contact email.';
  return null;
};

export const applyForPartnership = async (displayName, contactEmail) => {
  const problem = validateApplication(displayName, contactEmail);
  if (problem) throw new Error(problem);
  const { data, error } = await supabase.rpc('apply_referral_partner', {
    p_display_name: displayName.trim(),
    p_contact_email: contactEmail.trim(),
  });
  if (error) throw new Error(friendlyApplyError(error));
  const partner = normalizePartner(one(data));
  if (!partner) throw new Error('We could not submit your application. Please try again.');
  return partner;
};

// The signed-in user's partner row, or null (not a partner, or any error).
export const getMyPartner = async () => {
  try {
    const { data, error } = await supabase.rpc('my_referral_partner');
    if (error) return null;
    return normalizePartner(one(data));
  } catch {
    return null;
  }
};

export const getMySummary = async () => {
  try {
    const { data, error } = await supabase.rpc('my_referral_summary');
    const row = one(data);
    if (error || !row) return { ...EMPTY_SUMMARY, recent: [] };
    return {
      referred_events: int(row.referred_events),
      paid_events: int(row.paid_events),
      commission_owed_cents: int(row.commission_owed_cents),
      commission_paid_cents: int(row.commission_paid_cents),
      recent: Array.isArray(row.recent_commissions)
        ? row.recent_commissions.map((r) => ({
            event_name: String(r?.event_name ?? ''),
            sale_cents: int(r?.sale_cents),
            commission_cents: int(r?.commission_cents),
            status: String(r?.status ?? ''),
            created_at: r?.created_at ?? null,
          }))
        : [],
    };
  } catch {
    return { ...EMPTY_SUMMARY, recent: [] };
  }
};

// Best-effort and silent. Resolves true only when the server says it attributed
// the event; never throws and never shows anything to the user.
export const attributeEventReferral = async (eventId, code) => {
  if (!eventId || !code) return false;
  try {
    const { data, error } = await supabase.rpc('attribute_event_referral', {
      p_event_id: eventId,
      p_code: code,
    });
    return !error && data === true;
  } catch {
    return false;
  }
};

// Called right after an organizer creates an event. Attaches the stored
// referral code (if any) and clears it only once the server confirms. Bounded
// by a short timeout because paid events navigate to Paystack straight after,
// which would cancel a request still in flight. Never throws, never shows UI.
export const ATTRIBUTION_TIMEOUT_MS = 2000;
export const attributeNewEvent = async (eventId) => {
  try {
    const code = getReferralCode();
    if (!code || !eventId) return false;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ATTRIBUTION_TIMEOUT_MS);
    });
    const ok = await Promise.race([attributeEventReferral(eventId, code), timeout]);
    clearTimeout(timer);
    if (ok === true) clearReferralCode();
    return ok === true;
  } catch {
    return false;
  }
};
