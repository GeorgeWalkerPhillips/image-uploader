// Referral attribution capture. A partner's link is `/?ref=CODE`; we remember
// the code for 30 days so it can be attached to the event the visitor creates
// later. This is a UX convenience only: the server decides whether a code is
// real and attributes the event (attribute_event_referral RPC). Every storage
// access is wrapped because Safari private mode / in-app browsers can throw.
const STORAGE_KEY = 'valere:referralCode';
export const REFERRAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_RE = /^[A-Z0-9]{4,20}$/;

// Returns the uppercased code, or null if it is not a valid code shape.
export const normalizeReferralCode = (raw) => {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
};

export const storeReferralCode = (raw, now = Date.now()) => {
  const code = normalizeReferralCode(raw);
  if (!code) return null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, expires: now + REFERRAL_TTL_MS }));
  } catch {
    return null; // storage blocked: attribution just will not happen
  }
  return code;
};

export const clearReferralCode = () => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to do */
  }
};

// The stored code, or null if absent, expired, malformed or storage is unavailable.
export const getReferralCode = (now = Date.now()) => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const code = normalizeReferralCode(parsed?.code);
    if (!code || typeof parsed.expires !== 'number' || parsed.expires <= now) {
      clearReferralCode();
      return null;
    }
    return code;
  } catch {
    return null;
  }
};

// Reads `?ref=` from a location.search string and stores it if valid. Never
// throws and never changes the URL.
export const captureReferralFromSearch = (search) => {
  try {
    const raw = new URLSearchParams(search || '').get('ref');
    return raw ? storeReferralCode(raw) : null;
  } catch {
    return null;
  }
};
