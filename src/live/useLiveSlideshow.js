import { useEffect, useState } from 'react';
import { getPublicPhotoUrl } from '../services/uploadService';
import { fetchSlideshowInfo, fetchSlideshowFeed, fetchSlideshowIds } from './liveApi';

export const FEED_INTERVAL_MS = 6000;
export const IDS_INTERVAL_MS = 10000; // a hidden or removed photo leaves the screen within ~10 s
export const MAX_BACKOFF_MS = 60000;
export const MAX_ITEMS = 100; // keep only the newest ~100 in memory
export const FADE_MS = 1200;
export const SINCE_OVERLAP_MS = 5000;
export const IDS_SERVER_LIMIT = 1000; // a full list may be truncated: never drop on it
const PRELOAD_TIMEOUT_MS = 10000;
const MAX_SKIPS = 5;

export const backoffDelay = (failures) =>
  Math.min(MAX_BACKOFF_MS, FEED_INTERVAL_MS * 2 ** Math.max(0, failures));

// Resolves true when the image is decoded-ready in the browser cache, false on
// error/timeout. Never rejects.
export const preloadImage = (url) =>
  new Promise((resolve) => {
    if (!url) return resolve(false);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const img = new Image();
    const timer = setTimeout(() => finish(false), PRELOAD_TIMEOUT_MS);
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = url;
  });

// Owns everything about a running slideshow for one token: info, polling,
// the play queue and the cross-fade layers. Plain refs hold the mutable queue;
// React state only carries what the screen renders.
//
// status: 'connecting' | 'invalid' | 'ready'
export function useLiveSlideshow(token) {
  const [status, setStatus] = useState(token ? 'connecting' : 'invalid');
  const [info, setInfo] = useState(null);
  const [layers, setLayers] = useState([]); // up to 2: [fading-out, fading-in]
  const [count, setCount] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!token) {
      setStatus('invalid');
      setInfo(null);
      setLayers([]);
      setCount(0);
      return undefined;
    }

    setStatus('connecting');
    setInfo(null);
    setLayers([]);
    setCount(0);
    setReconnecting(false);

    let cancelled = false;
    const timers = new Set();
    const later = (fn, ms) => {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id;
    };

    const items = []; // newest first: { id, path, changedMs, seenAt }
    const byId = new Map();
    const priority = []; // ids that jump the queue
    let cursor = -1;
    let since = null; // raw changed_at string of the newest row seen
    let sinceMs = -Infinity;
    let seconds = 8;
    let currentId = null;
    let layerKey = 0;
    let playTimer = null;
    let advancing = false;
    let feedFailures = 0;

    const urlOf = (it) => getPublicPhotoUrl(it.path);

    const takeNext = () => {
      while (priority.length) {
        const it = byId.get(priority.shift());
        if (it) return it;
      }
      if (!items.length) return null;
      cursor = (cursor + 1) % items.length;
      return items[cursor];
    };

    const peekNext = () => {
      for (const id of priority) if (byId.has(id)) return byId.get(id);
      return items.length ? items[(cursor + 1) % items.length] : null;
    };

    const showLayer = (it) => {
      currentId = it.id;
      layerKey += 1;
      const layer = { key: layerKey, url: urlOf(it), id: it.id };
      setLayers((prev) => [...prev.slice(-1), layer]);
      later(() => setLayers((prev) => (prev.length > 1 ? prev.slice(-1) : prev)), FADE_MS + 300);
    };

    const advance = async () => {
      if (cancelled || advancing) return;
      advancing = true;
      playTimer = null;
      try {
        for (let skips = 0; skips < MAX_SKIPS; skips += 1) {
          const it = takeNext();
          if (!it) {
            // Nothing to show (yet): the screen renders the empty state and
            // applyRows() restarts playback when a photo arrives.
            currentId = null;
            setLayers([]);
            return;
          }
          const ok = await preloadImage(urlOf(it));
          if (cancelled) return;
          if (!ok) continue; // broken/slow image: skip it, never stall the show
          if (it.id !== currentId) showLayer(it);
          playTimer = later(advance, seconds * 1000);
          // Warm the browser cache for whatever plays after this one.
          const upcoming = peekNext();
          if (upcoming && upcoming.id !== it.id) preloadImage(urlOf(upcoming));
          return;
        }
        playTimer = later(advance, 5000);
      } finally {
        advancing = false;
      }
    };

    const kick = () => {
      if (cancelled || advancing || playTimer !== null) return;
      advance();
    };

    const removeAt = (index) => {
      const [gone] = items.splice(index, 1);
      byId.delete(gone.id);
      if (index <= cursor) cursor -= 1;
    };

    const applyRows = (rows) => {
      const now = Date.now();
      const initial = items.length === 0 && since === null;
      const fresh = [];
      for (const r of rows) {
        const path = r.display_path || r.thumb_path;
        const id = r.photo_id;
        if (!id || !path) continue;
        const changedMs = Date.parse(r.changed_at);
        if (Number.isFinite(changedMs) && changedMs > sinceMs) {
          sinceMs = changedMs;
          since = r.changed_at;
        }
        const existing = byId.get(id);
        if (existing) {
          existing.path = path;
          if (Number.isFinite(changedMs) && changedMs > existing.changedMs) {
            existing.changedMs = changedMs;
            if (!priority.includes(id)) priority.push(id); // re-approved: show soon
          }
          continue;
        }
        fresh.push({ id, path, changedMs: Number.isFinite(changedMs) ? changedMs : now, seenAt: now });
      }
      if (fresh.length) {
        // `fresh` is newest first (server order). Keep that order at the front
        // of the loop; play new arrivals oldest-first, next.
        items.unshift(...fresh);
        fresh.forEach((it) => byId.set(it.id, it));
        if (!initial) {
          cursor += fresh.length; // the loop carries on from where it was
          for (let i = fresh.length - 1; i >= 0; i -= 1) priority.push(fresh[i].id);
        }
        while (items.length > MAX_ITEMS) removeAt(items.length - 1);
      }
      setCount(items.length);
      if (items.length) kick();
    };

    const applyIds = (ids, startedAt) => {
      // slideshow_ids returns the newest 1000 approved photos and we hold at most
      // MAX_ITEMS (100) of the newest, so anything we hold that is missing from
      // the answer was hidden or deleted, even when the answer was truncated.
      const alive = new Set(ids);
      let currentGone = false;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        // A photo that arrived after this request began is not in its answer.
        if (!alive.has(items[i].id) && items[i].seenAt < startedAt) {
          if (items[i].id === currentId) currentGone = true;
          removeAt(i);
        }
      }
      if (currentGone && items.length && !advancing) {
        // The photo on screen was pulled: swap it now, not at the end of its slot.
        if (playTimer !== null) {
          clearTimeout(playTimer);
          timers.delete(playTimer);
          playTimer = null;
        }
        currentId = null;
        advance();
      }
      setCount(items.length);
      if (!items.length) {
        if (playTimer !== null) {
          clearTimeout(playTimer);
          timers.delete(playTimer);
          playTimer = null;
        }
        currentId = null;
        setLayers([]);
      }
    };

    const pollFeed = async () => {
      if (cancelled) return;
      try {
        // Ask for a little before the newest row seen: a row committed late can carry an
        // older timestamp. byId de-duplicates, so the overlap is harmless.
        const sinceArg = since ? new Date(sinceMs - SINCE_OVERLAP_MS).toISOString() : null;
        const rows = await fetchSlideshowFeed(token, sinceArg);
        if (cancelled) return;
        feedFailures = 0;
        setReconnecting(false);
        applyRows(rows);
        later(pollFeed, FEED_INTERVAL_MS);
      } catch {
        if (cancelled) return;
        feedFailures += 1;
        setReconnecting(true); // a quiet dot, never an error screen
        later(pollFeed, backoffDelay(feedFailures));
      }
    };

    const pollIds = async () => {
      if (cancelled) return;
      const startedAt = Date.now();
      try {
        // Re-validate the link too: a revoked/expired token is zero rows here.
        const current = await fetchSlideshowInfo(token);
        if (cancelled) return;
        if (!current) {
          // Revoked, replaced, expired or unpaid since we started: stop everything.
          cancelled = true;
          timers.forEach(clearTimeout);
          timers.clear();
          setStatus('invalid');
          setLayers([]);
          return;
        }
        seconds = current.secondsPerPhoto;
        setInfo(current);
        const ids = await fetchSlideshowIds(token);
        if (cancelled) return;
        applyIds(ids, startedAt);
      } catch {
        // Offline: the feed loop already shows the reconnecting dot.
      }
      later(pollIds, IDS_INTERVAL_MS);
    };

    let bootFailures = 0;
    const boot = async () => {
      if (cancelled) return;
      try {
        const first = await fetchSlideshowInfo(token);
        if (cancelled) return;
        if (!first) {
          setStatus('invalid');
          return;
        }
        seconds = first.secondsPerPhoto;
        setInfo(first);
        setStatus('ready');
        setReconnecting(false);
        pollFeed();
        later(pollIds, IDS_INTERVAL_MS);
      } catch {
        if (cancelled) return;
        bootFailures += 1;
        setReconnecting(true);
        later(boot, backoffDelay(bootFailures));
      }
    };

    boot();

    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, [token]);

  return { status, info, layers, count, reconnecting };
}
