import React from 'react';
import { render, screen, act } from '@testing-library/react';
import LiveSlideshow from './LiveSlideshow';
import { supabase } from '../supabaseClient';

jest.mock('../supabaseClient', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('../services/uploadService', () => ({
  getPublicPhotoUrl: (p) => `https://cdn.test/${p}`,
}));
jest.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, size }) => <svg data-testid="qr" data-value={value} data-size={size} />,
}));

const TOKEN = 'a'.repeat(64);
const INFO = { event_id: 'evt-1', event_name: 'Candice & Eduardo', seconds_per_photo: 8, show_qr: true };

let handlers;
const row = (id, changedAt, extra = {}) => ({
  photo_id: id,
  display_path: `${id}.display.jpg`,
  thumb_path: `${id}.thumb.jpg`,
  changed_at: changedAt,
  ...extra,
});

const settle = async (ms = 0) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
};

const shownSrc = () => {
  const imgs = document.querySelectorAll('img');
  return imgs.length ? imgs[imgs.length - 1].getAttribute('src') : null;
};
const calls = (name) => supabase.rpc.mock.calls.filter((c) => c[0] === name);

const RealImage = global.Image;

beforeEach(() => {
  jest.useFakeTimers();
  window.location.hash = `#t=${TOKEN}`;
  handlers = {
    slideshow_info: jest.fn(async () => ({ data: [INFO], error: null })),
    slideshow_feed: jest.fn(async () => ({ data: [], error: null })),
    slideshow_ids: jest.fn(async () => ({ data: [], error: null })),
  };
  supabase.rpc.mockImplementation((name, args) => handlers[name](args));
  // jsdom never loads images: pretend every preload succeeds.
  global.Image = class {
    set src(v) {
      this._src = v;
      Promise.resolve().then(() => this.onload && this.onload());
    }
    get src() {
      return this._src;
    }
  };
});

afterEach(() => {
  jest.useRealTimers();
  global.Image = RealImage;
  window.location.hash = '';
});

describe('LiveSlideshow display', () => {
  it('loads info + feed and shows the newest photo first, preferring the display variant', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({
      data: [row('c', '2026-12-08T10:03:00Z'), row('b', '2026-12-08T10:02:00Z', { display_path: null })],
      error: null,
    });
    render(<LiveSlideshow />);
    await settle();
    expect(handlers.slideshow_info).toHaveBeenCalledWith({ p_token: TOKEN });
    expect(handlers.slideshow_feed).toHaveBeenCalledWith({ p_token: TOKEN, p_since: null });
    expect(shownSrc()).toBe('https://cdn.test/c.display.jpg');

    await settle(8000);
    // b has no display variant: falls back to the thumbnail, never the original
    expect(shownSrc()).toBe('https://cdn.test/b.thumb.jpg');
  });

  it('never renders guest names or the event name', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({ data: [row('a', '2026-12-08T10:01:00Z')], error: null });
    const { container } = render(<LiveSlideshow />);
    await settle();
    expect(container.textContent).not.toMatch(/Candice|Eduardo/);
  });

  it('polls the feed every 6s with p_since = newest changed_at seen', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({
      data: [row('b', '2026-12-08T10:02:00.123456Z'), row('a', '2026-12-08T10:01:00Z')],
      error: null,
    });
    render(<LiveSlideshow />);
    await settle();
    await settle(6000);
    expect(handlers.slideshow_feed).toHaveBeenLastCalledWith({
      p_token: TOKEN,
      p_since: '2026-12-08T10:01:55.123Z',
    });
    const n = handlers.slideshow_feed.mock.calls.length;
    await settle(6000);
    expect(handlers.slideshow_feed.mock.calls.length).toBe(n + 1);
  });

  it('a new photo jumps the queue and then the loop continues', async () => {
    handlers.slideshow_feed
      .mockResolvedValueOnce({
        data: [row('c', '2026-12-08T10:03:00Z'), row('b', '2026-12-08T10:02:00Z'), row('a', '2026-12-08T10:01:00Z')],
        error: null,
      })
      .mockResolvedValueOnce({ data: [row('d', '2026-12-08T10:04:00Z')], error: null });
    handlers.slideshow_ids.mockResolvedValue({ data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }].map((r) => r.id), error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(shownSrc()).toContain('/c.');
    await settle(6000); // poll brings d
    await settle(2000); // dwell (8s) ends: d is next, not b
    expect(shownSrc()).toContain('/d.');
    await settle(8000);
    expect(shownSrc()).toContain('/b.');
    await settle(8000);
    expect(shownSrc()).toContain('/a.');
    await settle(8000);
    expect(shownSrc()).toContain('/d.'); // loop now includes d, newest first
  });

  it('drops photos that slideshow_ids no longer lists', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({
      data: [row('c', '2026-12-08T10:03:00Z'), row('b', '2026-12-08T10:02:00Z'), row('a', '2026-12-08T10:01:00Z')],
      error: null,
    });
    handlers.slideshow_ids.mockResolvedValue({ data: ['c', 'a'], error: null });
    render(<LiveSlideshow />);
    await settle();
    await settle(10000); // ids poll removes b
    const seen = new Set();
    for (let i = 0; i < 6; i += 1) {
      await settle(8000);
      seen.add(shownSrc());
    }
    expect(seen.has('https://cdn.test/b.display.jpg')).toBe(false);
    expect(seen.has('https://cdn.test/c.display.jpg')).toBe(true);
    expect(seen.has('https://cdn.test/a.display.jpg')).toBe(true);
    expect(calls('slideshow_ids').length).toBeGreaterThanOrEqual(1);
  });

  it('swaps the photo on screen as soon as it is hidden, not at the end of its slot', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({
      data: [row('c', '2026-12-08T10:03:00Z'), row('b', '2026-12-08T10:02:00Z')],
      error: null,
    });
    handlers.slideshow_ids.mockResolvedValue({ data: ['b'], error: null });
    handlers.slideshow_info.mockResolvedValue({ data: [{ ...INFO, seconds_per_photo: 12 }], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(shownSrc()).toContain('/c.');
    await settle(10500); // ids poll at 10 s lands mid-slot (12 s): c must go now
    expect(shownSrc()).toContain('/b.');
  });

  it('still drops a hidden photo when the ids list is full (1000 or more)', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({
      data: [row('c', '2026-12-08T10:03:00Z'), row('b', '2026-12-08T10:02:00Z')],
      error: null,
    });
    const full = Array.from({ length: 1000 }, (_, i) => `other-${i}`);
    handlers.slideshow_ids.mockResolvedValue({ data: [...full, 'b'], error: null });
    render(<LiveSlideshow />);
    await settle();
    await settle(10000);
    const seen = new Set();
    for (let i = 0; i < 4; i += 1) {
      await settle(8000);
      seen.add(shownSrc());
    }
    expect(seen.has('https://cdn.test/c.display.jpg')).toBe(false);
    expect(seen.has('https://cdn.test/b.display.jpg')).toBe(true);
  });

  it('a hung request times out and polling recovers', async () => {
    handlers.slideshow_feed
      .mockResolvedValueOnce({ data: [row('a', '2026-12-08T10:01:00Z')], error: null })
      .mockImplementationOnce(() => new Promise(() => {})) // never settles
      .mockResolvedValue({ data: [row('z', '2026-12-08T10:09:00Z')], error: null });
    handlers.slideshow_ids.mockResolvedValue({ data: ['a', 'z'], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(shownSrc()).toContain('/a.');
    await settle(6000); // hung poll starts
    await settle(15000); // times out, reconnecting dot, backoff
    await settle(60000); // retries and gets z
    const seen = new Set();
    for (let i = 0; i < 4; i += 1) {
      await settle(8000);
      seen.add(shownSrc());
    }
    expect(seen.has('https://cdn.test/z.display.jpg')).toBe(true);
  });

  it('shows a calm unavailable screen for an invalid or revoked token', async () => {
    handlers.slideshow_info.mockResolvedValue({ data: [], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(screen.getByText("This slideshow isn't available")).toBeInTheDocument();
    expect(handlers.slideshow_feed).not.toHaveBeenCalled();
  });

  it('shows the unavailable screen without any request when there is no token', async () => {
    window.location.hash = '';
    render(<LiveSlideshow />);
    await settle();
    expect(screen.getByText("This slideshow isn't available")).toBeInTheDocument();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('switches to the unavailable screen when the link is revoked while running', async () => {
    handlers.slideshow_feed.mockResolvedValue({ data: [row('a', '2026-12-08T10:01:00Z')], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(shownSrc()).toContain('/a.');
    handlers.slideshow_info.mockResolvedValue({ data: [], error: null });
    await settle(10000);
    expect(screen.getByText("This slideshow isn't available")).toBeInTheDocument();
  });

  it('empty state: large centred join QR with the guest join link', async () => {
    render(<LiveSlideshow />);
    await settle();
    expect(screen.getByText('Scan to add the first photo')).toBeInTheDocument();
    const qr = screen.getByTestId('qr');
    expect(qr.getAttribute('data-value')).toBe(`${window.location.origin}/?event=evt-1`);
  });

  it('empty state without show_qr has no QR', async () => {
    handlers.slideshow_info.mockResolvedValue({ data: [{ ...INFO, show_qr: false }], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(screen.queryByTestId('qr')).toBeNull();
    expect(screen.getByText('Waiting for the first photo')).toBeInTheDocument();
  });

  it('shows a quiet reconnecting dot on errors, keeps the photo, and recovers', async () => {
    handlers.slideshow_feed.mockResolvedValueOnce({ data: [row('a', '2026-12-08T10:01:00Z')], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(screen.queryByRole('status')).toBeNull();

    handlers.slideshow_feed.mockRejectedValue(new Error('offline'));
    await settle(6000);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
    expect(shownSrc()).toContain('/a.'); // no error screen, photo stays
    expect(screen.queryByText(/isn't available/)).toBeNull();

    // backoff: the next attempt is later than 6s
    const n = handlers.slideshow_feed.mock.calls.length;
    await settle(6000);
    expect(handlers.slideshow_feed.mock.calls.length).toBe(n);
    await settle(6000);
    expect(handlers.slideshow_feed.mock.calls.length).toBe(n + 1);

    handlers.slideshow_feed.mockResolvedValue({ data: [], error: null });
    await settle(30000);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('retries the first connection quietly instead of showing an error', async () => {
    handlers.slideshow_info.mockRejectedValueOnce(new Error('offline'));
    render(<LiveSlideshow />);
    await settle();
    expect(screen.queryByText(/isn't available/)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
    await settle(12000);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Scan to add the first photo')).toBeInTheDocument();
  });

  it('join chip fades in for ~10s every ~2 minutes; wordmark always present', async () => {
    handlers.slideshow_feed.mockResolvedValue({ data: [row('a', '2026-12-08T10:01:00Z')], error: null });
    handlers.slideshow_ids.mockResolvedValue({ data: ['a'], error: null });
    render(<LiveSlideshow />);
    await settle();
    const chip = screen.getByText('Add your photos').parentElement;
    expect(chip.className).not.toMatch(/chipVisible/);
    expect(screen.getByText('valere')).toBeInTheDocument();

    await settle(20000);
    expect(chip.className).toMatch(/chipVisible/);
    await settle(10000);
    expect(chip.className).not.toMatch(/chipVisible/);
    await settle(110000);
    expect(chip.className).toMatch(/chipVisible/);
  });

  it('no join chip when the organizer switched the QR off, but the wordmark stays', async () => {
    handlers.slideshow_info.mockResolvedValue({ data: [{ ...INFO, show_qr: false }], error: null });
    handlers.slideshow_feed.mockResolvedValue({ data: [row('a', '2026-12-08T10:01:00Z')], error: null });
    render(<LiveSlideshow />);
    await settle();
    expect(screen.queryByText('Add your photos')).toBeNull();
    expect(screen.getByText('valere')).toBeInTheDocument();
  });

  it('survives browsers without the Wake Lock API, and ignores wake lock errors', async () => {
    render(<LiveSlideshow />);
    await settle();
    expect(navigator.wakeLock).toBeUndefined();

    const request = jest.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
    const { unmount } = render(<LiveSlideshow />);
    await settle();
    expect(request).toHaveBeenCalledWith('screen');
    unmount();
    delete navigator.wakeLock;
  });

  it('marks the page noindex while mounted', async () => {
    const { unmount } = render(<LiveSlideshow />);
    await settle();
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex,nofollow');
    unmount();
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content') || '').not.toBe('noindex,nofollow');
  });
});
