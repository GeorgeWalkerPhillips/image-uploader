import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  denyConsent,
  getConsent,
  grantConsent,
  isConfigured,
  isLoaded,
  isTrackablePath,
  loadScripts,
  trackPageView,
  withdrawConsent,
} from './analytics';
import styles from './AnalyticsConsent.module.css';

// Tracks route changes (once the visitor has accepted) and shows the consent
// banner. Renders nothing at all when no analytics IDs are configured, and
// never on guest or Wedding HQ pages.
export function AnalyticsConsent() {
  const { pathname, search } = useLocation();
  const [choice, setChoice] = useState(() => getConsent());

  useEffect(() => {
    if (!isConfigured() || getConsent() !== 'granted') return;
    if (isTrackablePath(pathname, search)) {
      loadScripts();
    } else if (isLoaded()) {
      // Vendor scripts can't be unloaded, so entering a guest or Wedding HQ
      // page with them running forces a clean full page load instead.
      window.location.reload();
    }
  }, [pathname, search]);

  useEffect(() => {
    if (isConfigured() && choice === 'granted') trackPageView(pathname, search);
  }, [pathname, search, choice]);

  if (!isConfigured() || choice !== null || !isTrackablePath(pathname, search)) return null;

  const accept = () => {
    grantConsent();
    setChoice('granted');
  };
  const decline = () => {
    denyConsent();
    setChoice('denied');
  };

  return (
    <div className={styles.banner} role="region" aria-label="Cookie preferences">
      <p className={styles.text}>
        We'd like to use analytics and advertising cookies (Google and Meta) to see which ads bring
        people to Valere. Say no and nothing is loaded. See our{' '}
        <Link to="/privacy">privacy policy</Link>.
      </p>
      <div className={styles.actions}>
        <button type="button" className={styles.secondary} onClick={decline}>
          No thanks
        </button>
        <button type="button" className={styles.primary} onClick={accept}>
          Accept
        </button>
      </div>
    </div>
  );
}

// Lets a visitor withdraw (or give) consent later; shown on the privacy page.
export function CookiePreferences() {
  const [choice, setChoice] = useState(() => getConsent());
  if (!isConfigured()) return null;
  return (
    <p>
      Analytics and advertising cookies are currently{' '}
      <strong>{choice === 'granted' ? 'on' : 'off'}</strong>.{' '}
      {choice === 'granted' ? (
        <button type="button" onClick={withdrawConsent}>
          Turn off and remove cookies
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            grantConsent();
            setChoice('granted');
          }}
        >
          Turn on
        </button>
      )}
    </p>
  );
}
