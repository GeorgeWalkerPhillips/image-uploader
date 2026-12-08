import React, { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { usePageMeta } from '../seo/usePageMeta';
import { SITE_URL } from '../siteProfile';
import { readTokenFromHash } from './liveApi';
import { useLiveSlideshow, FADE_MS } from './useLiveSlideshow';
import styles from './LiveSlideshow.module.css';

// Nothing about a specific event is ever put in the head: this page is private.
const META = {
  title: 'Live slideshow',
  description: 'Live photo slideshow.',
  url: `${SITE_URL}/live`,
  robots: 'noindex,nofollow',
  image: { url: `${SITE_URL}/og-icon.png`, width: 512, height: 512, alt: 'Valere' },
};

// The join chip: a small frosted-glass card that fades in for a few seconds
// every couple of minutes. It lives in a fixed corner, never moves, and does
// nothing but fade.
export const CHIP_FIRST_DELAY_MS = 20000;
export const CHIP_VISIBLE_MS = 10000;
export const CHIP_EVERY_MS = 120000;

function useChipCycle(enabled) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return undefined;
    }
    let t;
    const show = () => {
      setVisible(true);
      t = setTimeout(() => {
        setVisible(false);
        t = setTimeout(show, CHIP_EVERY_MS - CHIP_VISIBLE_MS);
      }, CHIP_VISIBLE_MS);
    };
    t = setTimeout(show, CHIP_FIRST_DELAY_MS);
    return () => clearTimeout(t);
  }, [enabled]);
  return visible;
}

const fullscreenSupported = () =>
  typeof document !== 'undefined' &&
  Boolean(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);

const isFullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

const IDLE_MS = 3000;

function useIdle() {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let t = setTimeout(() => setIdle(true), IDLE_MS);
    const wake = () => {
      setIdle(false);
      clearTimeout(t);
      t = setTimeout(() => setIdle(true), IDLE_MS);
    };
    const events = ['mousemove', 'pointerdown', 'touchstart', 'keydown'];
    events.forEach((e) => window.addEventListener(e, wake, { passive: true }));
    return () => {
      clearTimeout(t);
      events.forEach((e) => window.removeEventListener(e, wake));
    };
  }, []);
  return idle;
}

// Keeps the TV from sleeping where the browser lets us. Strictly optional.
function useWakeLock() {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.wakeLock || !navigator.wakeLock.request) {
      return undefined;
    }
    let lock = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        const l = await navigator.wakeLock.request('screen');
        if (cancelled) {
          l.release().catch(() => {});
          return;
        }
        lock = l;
      } catch {
        // Denied, unsupported state or low battery: the show goes on regardless.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') acquire();
    };
    acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      if (lock) lock.release().catch(() => {});
    };
  }, []);
}

function useHashToken() {
  const [token, setToken] = useState(() => readTokenFromHash());
  useEffect(() => {
    const onChange = () => setToken(readTokenFromHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return token;
}

// The page owns the whole viewport on a black background.
function useBlackPage() {
  useEffect(() => {
    const body = document.body;
    const html = document.documentElement;
    const prev = [body.style.background, body.style.overflow, html.style.overflow, html.style.background];
    body.style.background = '#000';
    body.style.overflow = 'hidden';
    html.style.overflow = 'hidden';
    html.style.background = '#000';
    return () => {
      [body.style.background, body.style.overflow, html.style.overflow, html.style.background] = prev;
    };
  }, []);
}

export default function LiveSlideshow() {
  usePageMeta(META);
  useBlackPage();
  useWakeLock();
  const token = useHashToken();
  const { status, info, layers, count, reconnecting } = useLiveSlideshow(token);
  const idle = useIdle();
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const onChange = () => setFullscreen(isFullscreen());
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (isFullscreen()) {
        await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      } else {
        const el = document.documentElement;
        await (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
      }
    } catch {
      // Fullscreen refused (e.g. embedded browser): nothing to tell the viewer.
    }
  }, []);

  const showQr = Boolean(info?.showQr);
  const joinUrl = info ? `${window.location.origin}/?event=${info.eventId}` : '';
  const hasPhotos = count > 0 && layers.length > 0;
  const chipVisible = useChipCycle(status === 'ready' && showQr && hasPhotos);

  if (status === 'invalid') {
    return (
      <main className={styles.screen}>
        <div className={styles.unavailable}>
          <p className={styles.unavailableTitle}>This slideshow isn&apos;t available</p>
          <p className={styles.unavailableHint}>Ask the organizer for a new link.</p>
        </div>
        <span className={styles.wordmark}>valere</span>
      </main>
    );
  }

  const empty = status === 'ready' && count === 0;

  return (
    <main className={`${styles.screen} ${idle ? styles.idle : ''}`} aria-label="Live photo slideshow">
      {layers.map((layer) => (
        <img
          key={layer.key}
          className={styles.photo}
          style={{ '--fade': `${FADE_MS}ms`, '--hold': `${(info?.secondsPerPhoto || 8) + 2}s` }}
          src={layer.url}
          alt=""
          draggable={false}
        />
      ))}

      {empty && (
        <div className={styles.empty}>
          {showQr ? (
            <>
              <div className={styles.emptyQr}>
                <QRCodeSVG value={joinUrl} size={512} level="M" className={styles.emptyQrSvg} />
              </div>
              <p className={styles.emptyText}>Scan to add the first photo</p>
            </>
          ) : (
            <p className={styles.emptyText}>Waiting for the first photo</p>
          )}
        </div>
      )}

      {showQr && hasPhotos && (
        <div className={`${styles.chip} ${chipVisible ? styles.chipVisible : ''}`} aria-hidden={!chipVisible}>
          <span className={styles.chipQr}>
            <QRCodeSVG value={joinUrl} size={80} level="M" />
          </span>
          <span className={styles.chipText}>Add your photos</span>
        </div>
      )}

      <span className={styles.wordmark}>valere</span>

      {reconnecting && (
        <span className={styles.dot} role="status">
          <span className={styles.srOnly}>Reconnecting</span>
        </span>
      )}

      {fullscreenSupported() && (
        <button
          type="button"
          className={styles.fullscreenBtn}
          onClick={toggleFullscreen}
          aria-label={fullscreen ? 'Exit full screen' : 'Enter full screen'}
        >
          {fullscreen ? 'Exit full screen' : 'Full screen'}
        </button>
      )}
    </main>
  );
}
