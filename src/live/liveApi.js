// Thin wrappers over the slideshow_* RPCs (LIVE_SLIDESHOW_SPEC.md, Appendix A).
// All three are callable by an anonymous visitor: the unguessable token is the
// only credential and the database re-checks it (plus payment, tier and expiry)
// on every call. A bad/revoked/expired token is not an error: it is zero rows.
import { supabase } from '../supabaseClient';

// Token travels in the URL fragment (#t=<token>) so it never reaches a server
// in a request line. Returns null when absent or implausible (no RPC is made).
export const TOKEN_RE = /^[A-Za-z0-9_-]{16,200}$/;

export const readTokenFromHash = (hash = window.location.hash) => {
  try {
    const t = new URLSearchParams(String(hash || '').replace(/^#/, '')).get('t');
    return t && TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
};

// supabase-js has no request timeout: on a flaky TV Wi-Fi a fetch can hang forever
// and the polling loop would freeze. Time out so the existing backoff takes over.
export const RPC_TIMEOUT_MS = 15000;
const rpc = (name, args) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('slideshow request timed out')), RPC_TIMEOUT_MS);
  });
  return Promise.race([supabase.rpc(name, args), timeout]).finally(() => clearTimeout(timer));
};

const firstRow = (data) => (Array.isArray(data) ? data[0] || null : data || null);

// -> null (invalid) | { eventId, eventName, secondsPerPhoto, showQr }
export const fetchSlideshowInfo = async (token) => {
  const { data, error } = await rpc('slideshow_info', { p_token: token });
  if (error) throw error;
  const row = firstRow(data);
  if (!row) return null;
  return {
    eventId: row.event_id,
    eventName: row.event_name,
    secondsPerPhoto: [5, 8, 12].includes(Number(row.seconds_per_photo)) ? Number(row.seconds_per_photo) : 8,
    showQr: row.show_qr !== false,
  };
};

// -> [{ photo_id, display_path, thumb_path, changed_at }], newest first.
export const fetchSlideshowFeed = async (token, since = null) => {
  const { data, error } = await rpc('slideshow_feed', {
    p_token: token,
    p_since: since,
  });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
};

// -> string[] of approved photo ids (max 1000 server-side).
export const fetchSlideshowIds = async (token) => {
  const { data, error } = await rpc('slideshow_ids', { p_token: token });
  if (error) throw error;
  return (Array.isArray(data) ? data : []).map((x) =>
    x && typeof x === 'object' ? Object.values(x)[0] : x
  );
};
