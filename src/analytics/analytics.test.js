import { isTrackablePath, sanitizedLocation, getConsent, trackEvent, trackPurchaseOnce } from './analytics';

describe('isTrackablePath', () => {
  test.each(['/hq', '/hq/schedule', '/camera', '/gallery', '/reset-password'])(
    'blocks %s',
    (p) => expect(isTrackablePath(p)).toBe(false)
  );
  test('blocks guest invite links', () => {
    expect(isTrackablePath('/', '?event=abc')).toBe(false);
  });
  test.each(['/', '/wedding-planner', '/about', '/guides/x', '/blog/y', '/admin'])(
    'allows %s',
    (p) => expect(isTrackablePath(p)).toBe(true)
  );
});

describe('sanitizedLocation', () => {
  test('keeps only utm_* and gclid', () => {
    const url = sanitizedLocation(
      'https://x.test',
      '/admin',
      '?event=SECRET&reference=PAY1&utm_source=meta&utm_campaign=c1&gclid=g1'
    );
    expect(url).toBe('https://x.test/admin?utm_source=meta&utm_campaign=c1&gclid=g1');
    expect(url).not.toMatch(/SECRET|PAY1/);
  });
  test('no params gives a bare path', () => {
    expect(sanitizedLocation('https://x.test', '/about', '?a=1')).toBe('https://x.test/about');
  });
});

describe('without consent or ids', () => {
  beforeEach(() => {
    window.gtag = jest.fn();
    window.fbq = jest.fn();
    localStorage.clear();
  });
  test('consent defaults to null', () => expect(getConsent()).toBeNull());
  test('trackEvent sends nothing', () => {
    trackEvent('purchase', { value: 100 });
    expect(window.gtag).not.toHaveBeenCalled();
    expect(window.fbq).not.toHaveBeenCalled();
  });
  test('trackPurchaseOnce sends nothing', () => {
    trackPurchaseOnce('ref1', { value: 100 });
    expect(window.gtag).not.toHaveBeenCalled();
  });
});
