import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { QRCodeSVG } from 'qrcode.react';
import { supabase } from '../supabaseClient';
import { TIERS, tierHasLiveSlideshow } from '../services/pricingTiers';
import styles from './LiveSlideshowPanel.module.css';

const SECONDS_OPTIONS = [5, 8, 12];

export const slideshowLink = (token) => `${window.location.origin}/live#t=${token}`;

// Eligibility here is only about what to show. The database refuses
// enable_slideshow unless the event is paid and on an eligible tier, and the
// display screen re-checks on every poll.
export const eventHasSlideshow = (event) =>
  Boolean(event) && event.is_paid === true && tierHasLiveSlideshow(event.tier);

function SlideshowControls({ eventId }) {
  const [settings, setSettings] = useState(null); // { enabled, token, holdNew, seconds, showQr }
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const { data, error } = await supabase
        .rpc('get_slideshow_settings', { p_event_id: eventId })
        .single();
      if (error) throw error;
      if (!mounted.current) return;
      setSettings({
        enabled: data?.enabled === true,
        token: data?.token || null,
        holdNew: data?.hold_new === true,
        seconds: SECONDS_OPTIONS.includes(Number(data?.seconds_per_photo)) ? Number(data.seconds_per_photo) : 8,
        showQr: data?.show_qr !== false,
      });
    } catch (err) {
      console.error('Failed to load slideshow settings:', err);
      if (mounted.current) setLoadError(true);
    }
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  const turnOn = async (isNewLink = false) => {
    setBusy(true);
    try {
      const { data: token, error } = await supabase.rpc('enable_slideshow', { p_event_id: eventId });
      if (error) throw error;
      if (!token) throw new Error('No link returned');
      if (!mounted.current) return;
      setSettings((prev) => ({ ...(prev || { holdNew: false, seconds: 8, showQr: true }), enabled: true, token }));
      toast.success(isNewLink ? 'New link created. The old link no longer works.' : 'Live slideshow is on.');
    } catch (err) {
      console.error('enable_slideshow failed:', err);
      toast.error('Could not turn on the live slideshow. Please try again.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const newLink = async () => {
    if (
      !window.confirm(
        'Create a new link? The current link stops working straight away, so any screen using it will need the new one.'
      )
    ) {
      return;
    }
    await turnOn(true);
  };

  const turnOff = async () => {
    if (!window.confirm('Turn off the live slideshow? The link stops working straight away.')) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('disable_slideshow', { p_event_id: eventId });
      if (error) throw error;
      if (!mounted.current) return;
      setSettings((prev) => ({ ...prev, enabled: false, token: null }));
      toast.success('Live slideshow is off.');
    } catch (err) {
      console.error('disable_slideshow failed:', err);
      toast.error('Could not turn off the live slideshow. Please try again.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  // One setting at a time, saved straight away; reverted if the save fails.
  const change = async (patch) => {
    const previous = settings;
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const { error } = await supabase.rpc('update_slideshow_settings', {
        p_event_id: eventId,
        p_hold_new: next.holdNew,
        p_seconds_per_photo: next.seconds,
        p_show_qr: next.showQr,
      });
      if (error) throw error;
    } catch (err) {
      console.error('update_slideshow_settings failed:', err);
      if (mounted.current) setSettings(previous);
      toast.error('Could not save that setting. Please try again.');
    }
  };

  const copy = async (link) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Slideshow link copied');
    } catch {
      toast.error('Failed to copy');
    }
  };

  if (loadError) {
    return (
      <div className={styles.panel}>
        <h4 className={styles.title}>Live slideshow</h4>
        <p className={styles.muted}>We couldn&apos;t load the slideshow settings.</p>
        <button type="button" className={styles.btn} onClick={load}>
          Try again
        </button>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className={styles.panel}>
        <h4 className={styles.title}>Live slideshow</h4>
        <p className={styles.muted} role="status">Loading…</p>
      </div>
    );
  }

  if (!settings.enabled) {
    return (
      <div className={styles.panel}>
        <h4 className={styles.title}>Live slideshow</h4>
        <p className={styles.muted}>
          Show guests&apos; photos on a big screen at your event. They appear within seconds of being uploaded.
        </p>
        <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => turnOn(false)} disabled={busy}>
          {busy ? 'Turning on…' : 'Turn on'}
        </button>
      </div>
    );
  }

  const link = slideshowLink(settings.token);
  const idPrefix = `slideshow-${eventId}`;

  return (
    <div className={styles.panel}>
      <h4 className={styles.title}>
        Live slideshow <span className={styles.on}>On</span>
      </h4>

      <p className={styles.warning} role="note">
        Anyone with this link can see this event&apos;s photos on screen. Only share it with whoever is running the
        screen. If it gets out, use New link to stop the old one.
      </p>

      <label className={styles.label} htmlFor={`${idPrefix}-link`}>
        Slideshow link
      </label>
      <div className={styles.linkRow}>
        <input
          id={`${idPrefix}-link`}
          className={styles.linkInput}
          type="text"
          readOnly
          value={link}
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className={styles.btn} onClick={() => copy(link)}>
          Copy
        </button>
      </div>

      <div className={styles.buttonRow}>
        <a className={`${styles.btn} ${styles.btnPrimary}`} href={link} target="_blank" rel="noopener noreferrer">
          Open on this device
        </a>
      </div>

      <div className={styles.qr}>
        <QRCodeSVG value={link} size={132} level="M" />
        <p className={styles.muted}>Scan to open the slideshow on a phone or tablet.</p>
      </div>

      <fieldset className={styles.settings}>
        <legend className={styles.legend}>Settings</legend>

        <label className={styles.check}>
          <input
            type="checkbox"
            checked={settings.holdNew}
            onChange={(e) => change({ holdNew: e.target.checked })}
          />
          <span>Hold new photos for my approval</span>
        </label>

        <label className={styles.check}>
          <input
            type="checkbox"
            checked={settings.showQr}
            onChange={(e) => change({ showQr: e.target.checked })}
          />
          <span>Show join QR on screen</span>
        </label>

        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${idPrefix}-seconds`}>
            Seconds per photo
          </label>
          <select
            id={`${idPrefix}-seconds`}
            className={styles.select}
            value={settings.seconds}
            onChange={(e) => change({ seconds: Number(e.target.value) })}
          >
            {SECONDS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s} seconds
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      <div className={styles.buttonRow}>
        <button type="button" className={styles.btn} onClick={newLink} disabled={busy}>
          New link
        </button>
        <button type="button" className={`${styles.btn} ${styles.btnDanger}`} onClick={turnOff} disabled={busy}>
          Turn off
        </button>
      </div>
    </div>
  );
}

// The "Live slideshow" block on an event card. Whole Reel (paid) events get the
// controls; everything else gets a single informational line, no button.
export function LiveSlideshowPanel({ event }) {
  if (!eventHasSlideshow(event)) {
    return (
      <p className={styles.included}>Live slideshow is included with {TIERS.unlimited.name}</p>
    );
  }
  return <SlideshowControls eventId={event.id} />;
}
