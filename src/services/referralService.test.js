import { supabase } from '../supabaseClient';
import { getReferralCode, storeReferralCode } from '../utils/referralCode';
import {
  applyForPartnership,
  attributeEventReferral,
  getMyPartner,
  getMySummary,
  attributeNewEvent,
  validateApplication,
} from './referralService';

jest.mock('../supabaseClient', () => ({ supabase: { rpc: jest.fn() } }));

const PARTNER = { id: 'p1', display_name: 'Lens Co', code: 'LENS12', status: 'approved', commission_bps: 1500 };

beforeEach(() => supabase.rpc.mockReset());

describe('applyForPartnership', () => {
  it('calls the RPC with trimmed args and returns the partner', async () => {
    supabase.rpc.mockResolvedValue({ data: { ...PARTNER, status: 'pending', code: null }, error: null });
    const p = await applyForPartnership('  Lens Co ', ' a@b.co ');
    expect(supabase.rpc).toHaveBeenCalledWith('apply_referral_partner', {
      p_display_name: 'Lens Co',
      p_contact_email: 'a@b.co',
    });
    expect(p.status).toBe('pending');
    expect(p.code).toBeNull();
  });
  it('accepts a one-row array', async () => {
    supabase.rpc.mockResolvedValue({ data: [PARTNER], error: null });
    expect((await applyForPartnership('Lens Co', 'a@b.co')).id).toBe('p1');
  });
  it('rejects bad input without calling the server', async () => {
    await expect(applyForPartnership('x', 'a@b.co')).rejects.toThrow(/name/i);
    await expect(applyForPartnership('Lens Co', 'nope')).rejects.toThrow(/email/i);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
  it('turns server errors into friendly messages (no raw SQL text)', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'duplicate key value violates unique constraint "x"' } });
    await expect(applyForPartnership('Lens Co', 'a@b.co')).rejects.toThrow('You have already applied. We will be in touch.');
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'boom internal' } });
    await expect(applyForPartnership('Lens Co', 'a@b.co')).rejects.toThrow(/could not submit/i);
  });
  it('fails if the server returns nothing usable', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: null });
    await expect(applyForPartnership('Lens Co', 'a@b.co')).rejects.toThrow(/could not submit/i);
  });
});

describe('validateApplication', () => {
  it('returns null for good input', () => expect(validateApplication('Lens Co', 'a@b.co')).toBeNull());
});

describe('getMyPartner', () => {
  it('returns the partner row', async () => {
    supabase.rpc.mockResolvedValue({ data: PARTNER, error: null });
    expect(await getMyPartner()).toEqual(PARTNER);
    expect(supabase.rpc).toHaveBeenCalledWith('my_referral_partner');
  });
  it('fails closed to null on null, error or throw', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: null });
    expect(await getMyPartner()).toBeNull();
    supabase.rpc.mockResolvedValue({ data: PARTNER, error: { message: 'x' } });
    expect(await getMyPartner()).toBeNull();
    supabase.rpc.mockRejectedValue(new Error('net'));
    expect(await getMyPartner()).toBeNull();
  });
});

describe('getMySummary', () => {
  it('normalizes numbers and rows', async () => {
    supabase.rpc.mockResolvedValue({
      data: {
        referred_events: 3,
        paid_events: '2',
        commission_owed_cents: 5985,
        commission_paid_cents: null,
        recent_commissions: [{ event_name: 'Wed', sale_cents: 39900, commission_cents: 5985, status: 'owed', created_at: '2026-11-01' }],
      },
      error: null,
    });
    const s = await getMySummary();
    expect(s.paid_events).toBe(2);
    expect(s.commission_paid_cents).toBe(0);
    expect(s.recent[0].commission_cents).toBe(5985);
  });
  it('returns an empty summary on error', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    const s = await getMySummary();
    expect(s.referred_events).toBe(0);
    expect(s.recent).toEqual([]);
  });
});

describe('attributeEventReferral', () => {
  it('is true only when the RPC returns true', async () => {
    supabase.rpc.mockResolvedValue({ data: true, error: null });
    expect(await attributeEventReferral('e1', 'LENS12')).toBe(true);
    expect(supabase.rpc).toHaveBeenCalledWith('attribute_event_referral', { p_event_id: 'e1', p_code: 'LENS12' });
    supabase.rpc.mockResolvedValue({ data: false, error: null });
    expect(await attributeEventReferral('e1', 'LENS12')).toBe(false);
    supabase.rpc.mockResolvedValue({ data: true, error: { message: 'x' } });
    expect(await attributeEventReferral('e1', 'LENS12')).toBe(false);
  });
  it('never throws and skips the call without inputs', async () => {
    supabase.rpc.mockRejectedValue(new Error('net'));
    expect(await attributeEventReferral('e1', 'LENS12')).toBe(false);
    supabase.rpc.mockClear();
    expect(await attributeEventReferral(null, 'LENS12')).toBe(false);
    expect(await attributeEventReferral('e1', null)).toBe(false);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe('attributeNewEvent', () => {
  beforeEach(() => localStorage.clear());

  it('does nothing without a stored code', async () => {
    expect(await attributeNewEvent('e1')).toBe(false);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
  it('clears the code only after a true result', async () => {
    storeReferralCode('LENS12');
    supabase.rpc.mockResolvedValue({ data: false, error: null });
    expect(await attributeNewEvent('e1')).toBe(false);
    expect(getReferralCode()).toBe('LENS12');
    supabase.rpc.mockResolvedValue({ data: true, error: null });
    expect(await attributeNewEvent('e1')).toBe(true);
    expect(getReferralCode()).toBeNull();
  });
  it('keeps the code and never throws when the call fails', async () => {
    storeReferralCode('LENS12');
    supabase.rpc.mockRejectedValue(new Error('net'));
    expect(await attributeNewEvent('e1')).toBe(false);
    expect(getReferralCode()).toBe('LENS12');
  });
  it('gives up after the timeout so a payment redirect is not delayed', async () => {
    jest.useFakeTimers();
    try {
      storeReferralCode('LENS12');
      supabase.rpc.mockReturnValue(new Promise(() => {}));
      const p = attributeNewEvent('e1');
      jest.advanceTimersByTime(2100);
      expect(await p).toBe(false);
      expect(getReferralCode()).toBe('LENS12');
    } finally {
      jest.useRealTimers();
    }
  });
});
