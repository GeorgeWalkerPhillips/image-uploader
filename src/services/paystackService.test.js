import { supabase } from '../supabaseClient';
import { initializePaystackTransaction } from './paystackService';

jest.mock('../supabaseClient', () => ({ supabase: { functions: { invoke: jest.fn() } } }));

beforeEach(() => {
  supabase.functions.invoke.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => console.error.mockRestore());

describe('initializePaystackTransaction', () => {
  it('omits discountCode when none is given', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { authorization_url: 'https://x' }, error: null });
    await initializePaystackTransaction('e1', 'Name', 'u1', 'a@b.co', 'starter');
    const body = supabase.functions.invoke.mock.calls[0][1].body;
    expect(body).not.toHaveProperty('discountCode');
  });

  it('passes the discountCode through', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { authorization_url: 'https://x' }, error: null });
    const data = await initializePaystackTransaction('e1', 'Name', 'u1', 'a@b.co', 'starter', 'abc123');
    expect(supabase.functions.invoke.mock.calls[0][1].body.discountCode).toBe('abc123');
    expect(data.authorization_url).toBe('https://x');
  });

  it('surfaces invalid_discount distinctly', async () => {
    supabase.functions.invoke.mockResolvedValue({
      data: null,
      error: { message: 'non-2xx', context: { json: async () => ({ error: 'bad', code: 'invalid_discount' }) } },
    });
    await expect(
      initializePaystackTransaction('e1', 'Name', 'u1', 'a@b.co', 'starter', 'abc123')
    ).rejects.toMatchObject({ code: 'invalid_discount' });
  });

  it('keeps the generic failure for other errors', async () => {
    supabase.functions.invoke.mockResolvedValue({
      data: null,
      error: { message: 'boom', context: { json: async () => ({ error: 'x' }) } },
    });
    const err = await initializePaystackTransaction('e1', 'N', 'u1', 'a@b.co', 'starter', 'abc').catch((e) => e);
    expect(err.message).toBe('Failed to start payment');
    expect(err.code).toBeUndefined();
  });
});
