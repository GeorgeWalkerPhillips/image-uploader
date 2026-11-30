import {
  REFERRAL_TTL_MS,
  captureReferralFromSearch,
  clearReferralCode,
  getReferralCode,
  normalizeReferralCode,
  storeReferralCode,
} from './referralCode';

beforeEach(() => localStorage.clear());

describe('normalizeReferralCode', () => {
  it('uppercases and accepts 4 to 20 alphanumerics', () => {
    expect(normalizeReferralCode('abcd')).toBe('ABCD');
    expect(normalizeReferralCode(' ab12cd ')).toBe('AB12CD');
    expect(normalizeReferralCode('A'.repeat(20))).toBe('A'.repeat(20));
  });
  it.each([['abc'], ['A'.repeat(21)], ['AB-CD'], ['AB CD'], ['<script>'], [''], [null], [undefined], [1234]])(
    'rejects %p',
    (v) => expect(normalizeReferralCode(v)).toBeNull()
  );
});

describe('store / get / clear', () => {
  it('round-trips a valid code', () => {
    expect(storeReferralCode('val123')).toBe('VAL123');
    expect(getReferralCode()).toBe('VAL123');
    clearReferralCode();
    expect(getReferralCode()).toBeNull();
  });
  it('does not store an invalid code', () => {
    expect(storeReferralCode('no')).toBeNull();
    expect(getReferralCode()).toBeNull();
  });
  it('expires after 30 days and cleans up', () => {
    storeReferralCode('VAL123', 1000);
    expect(getReferralCode(1000 + REFERRAL_TTL_MS - 1)).toBe('VAL123');
    expect(getReferralCode(1000 + REFERRAL_TTL_MS)).toBeNull();
    expect(localStorage.length).toBe(0);
  });
  it('ignores tampered storage', () => {
    localStorage.setItem('valere:referralCode', '{not json');
    expect(getReferralCode()).toBeNull();
    localStorage.setItem('valere:referralCode', JSON.stringify({ code: 'bad code', expires: Date.now() + 5000 }));
    expect(getReferralCode()).toBeNull();
    localStorage.setItem('valere:referralCode', JSON.stringify({ code: 'GOOD1' }));
    expect(getReferralCode()).toBeNull();
  });
});

describe('storage unavailable', () => {
  let spies;
  beforeEach(() => {
    const boom = () => {
      throw new Error('blocked');
    };
    spies = ['getItem', 'setItem', 'removeItem'].map((m) => jest.spyOn(Storage.prototype, m).mockImplementation(boom));
  });
  afterEach(() => spies.forEach((s) => s.mockRestore()));

  it('never throws', () => {
    expect(storeReferralCode('VAL123')).toBeNull();
    expect(getReferralCode()).toBeNull();
    expect(() => clearReferralCode()).not.toThrow();
    expect(captureReferralFromSearch('?ref=VAL123')).toBeNull();
  });
});

describe('captureReferralFromSearch', () => {
  it('stores a valid ?ref= and leaves other params alone', () => {
    expect(captureReferralFromSearch('?event=abc&ref=val123')).toBe('VAL123');
    expect(getReferralCode()).toBe('VAL123');
  });
  it('ignores missing or invalid values', () => {
    expect(captureReferralFromSearch('?event=abc')).toBeNull();
    expect(captureReferralFromSearch('?ref=%3Cx%3E')).toBeNull();
    expect(captureReferralFromSearch('')).toBeNull();
    expect(getReferralCode()).toBeNull();
  });
  it('keeps an earlier code when a later URL has no valid ref', () => {
    captureReferralFromSearch('?ref=FIRST1');
    captureReferralFromSearch('?ref=!!');
    expect(getReferralCode()).toBe('FIRST1');
  });
});
