// Consent-gated marketing analytics (GA4 + Meta Pixel).
//
// Design rules (see CLAUDE.md "Analytics"):
//  - Nothing loads, and nothing is sent, until the visitor clicks Accept.
//  - Nothing loads at all unless REACT_APP_GA4_ID / REACT_APP_META_PIXEL_ID
//    are set, so local dev, tests and previews send no data.
//  - Never track Wedding HQ (/hq), guest pages (/camera, /gallery) or guest
//    event links (/?event=...). Guests are people at someone's wedding; they
//    never see ad tracking.
//  - Only the path (plus utm_*/gclid for campaign attribution) is ever sent as
//    the page URL, so event ids, payment references and invite tokens in the
//    query string or fragment never reach a third party.
//  - Every storage access is wrapped: Safari private mode and in-app browsers
//    can throw.

const CONSENT_KEY = 'valere:analyticsConsent';
const PURCHASE_SEEN_KEY = 'valere:analyticsPurchases';

const GA4_ID = (process.env.REACT_APP_GA4_ID || '').trim();
const META_PIXEL_ID = (process.env.REACT_APP_META_PIXEL_ID || '').trim();

const GA4_RE = /^G-[A-Z0-9]{4,20}$/;
const PIXEL_RE = /^\d{5,20}$/;

export const isConfigured = () => GA4_RE.test(GA4_ID) || PIXEL_RE.test(META_PIXEL_ID);

// Paths that are never tracked (prefix match on the path segment).
const BLOCKED_PREFIXES = ['/hq', '/camera', '/gallery', '/reset-password'];
const ALLOWED_PARAMS = /^(utm_[a-z_]+|gclid)$/i;

export const isTrackablePath = (pathname, search = '') => {
  if (typeof pathname !== 'string') return false;
  const path = pathname.toLowerCase();
  if (BLOCKED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return false;
  try {
    // A guest invite link (/?event=<id>) redirects to the camera: not a visit
    // to the marketing site.
    if (new URLSearchParams(search).get('event')) return false;
  } catch {
    return false;
  }
  return true;
};

// The URL we report: origin + path, keeping only campaign parameters.
export const sanitizedLocation = (origin, pathname, search = '') => {
  let kept = '';
  try {
    const out = new URLSearchParams();
    new URLSearchParams(search).forEach((value, key) => {
      if (ALLOWED_PARAMS.test(key)) out.set(key, value.slice(0, 100));
    });
    kept = out.toString();
  } catch {
    kept = '';
  }
  return `${origin}${pathname}${kept ? `?${kept}` : ''}`;
};

// ---- consent -------------------------------------------------------------

export const getConsent = () => {
  try {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === 'granted' || v === 'denied' ? v : null;
  } catch {
    return null;
  }
};

const setConsentValue = (value) => {
  try {
    localStorage.setItem(CONSENT_KEY, value);
  } catch {
    /* choice just will not persist */
  }
};

let loaded = false;

export const grantConsent = () => {
  setConsentValue('granted');
  loadScripts();
};

export const denyConsent = () => setConsentValue('denied');

const hasConsent = () => getConsent() === 'granted';

// ---- script loading ------------------------------------------------------

const addScript = (src) => {
  const s = document.createElement('script');
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
};

export const loadScripts = () => {
  if (loaded || !hasConsent() || typeof document === 'undefined') return;
  const useGa = GA4_RE.test(GA4_ID);
  const usePixel = PIXEL_RE.test(META_PIXEL_ID);
  if (!useGa && !usePixel) return;
  loaded = true;

  if (useGa) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      window.dataLayer.push(arguments); // eslint-disable-line prefer-rest-params
    };
    window.gtag('js', new Date());
    // Page views are sent manually (SPA) with a sanitised location.
    window.gtag('config', GA4_ID, { send_page_view: false, anonymize_ip: true });
    addScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA4_ID)}`);
  }

  if (usePixel) {
    if (!window.fbq) {
      const n = function fbq() {
        if (n.callMethod) n.callMethod.apply(n, arguments); // eslint-disable-line prefer-rest-params
        else n.queue.push(arguments); // eslint-disable-line prefer-rest-params
      };
      n.push = n;
      n.loaded = true;
      n.version = '2.0';
      n.queue = [];
      window.fbq = n;
      window._fbq = n;
    }
    window.fbq('init', META_PIXEL_ID);
    addScript('https://connect.facebook.net/en_US/fbevents.js');
  }
};

// ---- sending -------------------------------------------------------------

export const trackPageView = (pathname, search = '') => {
  if (!loaded || !hasConsent() || !isTrackablePath(pathname, search)) return;
  const location = sanitizedLocation(window.location.origin, pathname, search);
  if (window.gtag) {
    window.gtag('event', 'page_view', { page_location: location, page_path: pathname });
  }
  if (window.fbq) window.fbq('track', 'PageView');
};

// Funnel events. GA4 names are custom/standard; Meta uses its standard events
// so ad optimisation can use them.
const META_EVENT = {
  event_created: 'Lead',
  begin_checkout: 'InitiateCheckout',
  purchase: 'Purchase',
};

// params: { value (ZAR, major units), currency, transaction_id, tier, item }
export const trackEvent = (name, params = {}) => {
  if (!loaded || !hasConsent()) return;
  const clean = {};
  if (params.tier) clean.tier = String(params.tier);
  if (params.item) clean.item = String(params.item);
  if (typeof params.value === 'number' && Number.isFinite(params.value)) {
    clean.value = params.value;
    clean.currency = params.currency || 'ZAR';
  }
  if (params.transaction_id) clean.transaction_id = String(params.transaction_id);

  if (window.gtag) window.gtag('event', name, clean);

  const metaName = META_EVENT[name];
  if (window.fbq && metaName) {
    const metaParams = {};
    if (clean.value !== undefined) {
      metaParams.value = clean.value;
      metaParams.currency = clean.currency;
    }
    if (clean.item) metaParams.content_name = clean.item;
    // eventID lets Meta dedupe a purchase if the server API is added later.
    const opts = clean.transaction_id ? { eventID: clean.transaction_id } : undefined;
    window.fbq('track', metaName, metaParams, opts);
  }
};

// A purchase is reported once per payment reference, even if the page reloads.
export const trackPurchaseOnce = (reference, params) => {
  if (!reference) return;
  let seen = [];
  try {
    seen = JSON.parse(localStorage.getItem(PURCHASE_SEEN_KEY) || '[]');
    if (!Array.isArray(seen)) seen = [];
  } catch {
    seen = [];
  }
  if (seen.includes(reference)) return;
  trackEvent('purchase', { ...params, transaction_id: reference });
  try {
    localStorage.setItem(PURCHASE_SEEN_KEY, JSON.stringify([...seen, reference].slice(-50)));
  } catch {
    /* worst case a reload double-counts */
  }
};
