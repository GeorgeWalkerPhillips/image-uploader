import { snapshotFile, ensureUploadSession } from './uploadService';
import { supabase } from '../supabaseClient';
import { grantEventAccess } from './eventAccessService';

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: { getSession: jest.fn(), signInAnonymously: jest.fn() },
    from: jest.fn(),
    storage: { from: jest.fn() },
  },
}));
jest.mock('./errorLogger', () => ({ logError: jest.fn() }));
jest.mock('./eventAccessService', () => ({ grantEventAccess: jest.fn() }));

describe('snapshotFile', () => {
  it('copies the bytes into an in-memory file', async () => {
    const file = new File(['abc'], 'a.jpg', { type: 'image/jpeg' });
    const copy = await snapshotFile(file);
    expect(copy.size).toBe(3);
    expect(copy.name).toBe('a.jpg');
    expect(copy.type).toBe('image/jpeg');
  });

  it('rejects permanently when the file has no bytes', async () => {
    const empty = { name: 'a.jpg', type: 'image/jpeg', arrayBuffer: async () => new ArrayBuffer(0) };
    await expect(snapshotFile(empty)).rejects.toMatchObject({ permanent: true });
  });

  it('rejects permanently when the file cannot be read', async () => {
    const broken = { name: 'a.jpg', arrayBuffer: async () => { throw new Error('gone'); } };
    await expect(snapshotFile(broken)).rejects.toMatchObject({ permanent: true });
  });
});

describe('ensureUploadSession', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps the current user when the session matches', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
    await expect(ensureUploadSession('e1', 'u1')).resolves.toBe('u1');
    expect(supabase.auth.signInAnonymously).not.toHaveBeenCalled();
    expect(grantEventAccess).not.toHaveBeenCalled();
  });

  it('starts a new guest session and re-joins the event when there is none', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
    supabase.auth.signInAnonymously.mockResolvedValue({ data: { user: { id: 'u2' } }, error: null });
    await expect(ensureUploadSession('e1', 'u1')).resolves.toBe('u2');
    expect(grantEventAccess).toHaveBeenCalledWith('e1', 'u2', 'upload');
  });

  it('grants access when the session belongs to a different user than the caller thinks', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'u3' } } } });
    await expect(ensureUploadSession('e1', 'u1')).resolves.toBe('u3');
    expect(grantEventAccess).toHaveBeenCalledWith('e1', 'u3', 'upload');
  });

  it('fails with a clear message when a session cannot be restored', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
    supabase.auth.signInAnonymously.mockResolvedValue({ data: {}, error: new Error('x') });
    await expect(ensureUploadSession('e1', 'u1')).rejects.toThrow(/reload/i);
  });
});
