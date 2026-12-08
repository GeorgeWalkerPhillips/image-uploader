import { uploadImage, deletePhoto } from './uploadService';
import { supabase } from '../supabaseClient';
import { validateImage, getImageDimensions, normalizeImage } from '../utils/imageValidation';
import { createThumbnail, createDisplayVariant } from '../utils/thumbnail';

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: { getSession: jest.fn() },
    from: jest.fn(),
    storage: { from: jest.fn() },
  },
}));
jest.mock('./errorLogger', () => ({ logError: jest.fn() }));
jest.mock('./eventAccessService', () => ({ grantEventAccess: jest.fn() }));
jest.mock('../utils/rateLimiter', () => ({ checkRateLimit: jest.fn() }));
jest.mock('../utils/imageValidation', () => ({
  validateImage: jest.fn(),
  getImageDimensions: jest.fn(),
  normalizeImage: jest.fn(),
}));
jest.mock('../utils/thumbnail', () => ({
  ...jest.requireActual('../utils/thumbnail'),
  createThumbnail: jest.fn(),
  createDisplayVariant: jest.fn(),
}));

let event;
let upload;
let remove;
let insert;
let insertResult;
let deleteEq;

beforeEach(() => {
  jest.clearAllMocks();
  event = { photo_cap_per_guest: null, is_paid: true, payment_status: 'completed', created_by: 'owner', tier: 'unlimited' };
  insertResult = { error: null };
  upload = jest.fn(async () => ({ data: {}, error: null }));
  remove = jest.fn(async () => ({ error: null }));
  insert = jest.fn(async () => insertResult);
  deleteEq = jest.fn(async () => ({ error: null }));
  supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'g1' } } } });
  supabase.storage.from.mockReturnValue({ upload, remove });
  supabase.from.mockImplementation((table) =>
    table === 'events'
      ? { select: () => ({ eq: () => ({ single: async () => ({ data: event, error: null }) }) }) }
      : { insert, delete: () => ({ eq: deleteEq }) }
  );
  // CRA runs Jest with resetMocks, so every mock is re-armed here.
  validateImage.mockReturnValue([]);
  getImageDimensions.mockResolvedValue({ width: 4000, height: 3000 });
  normalizeImage.mockImplementation(async (f) => f);
  createThumbnail.mockResolvedValue(new Blob(['t']));
  createDisplayVariant.mockResolvedValue(new Blob(['d']));
});

const run = () => uploadImage(new File(['abc'], 'a.jpg', { type: 'image/jpeg' }), 'e1', 'g1');
const uploadedPaths = () => upload.mock.calls.map((c) => c[0]);

describe('uploadImage display variant (live slideshow)', () => {
  it('unlimited + paid: uploads the variant before the insert and records display_path', async () => {
    const result = await run();
    expect(result.success).toBe(true);
    const paths = uploadedPaths();
    expect(paths).toHaveLength(3);
    const [original, thumb, display] = paths;
    expect(thumb).toBe(`${original}.thumb.jpg`);
    expect(display).toBe(`${original}.display.jpg`);
    expect(upload.mock.calls[2][2]).toMatchObject({ contentType: 'image/jpeg', upsert: false });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0][0]).toMatchObject({ thumb_path: thumb, display_path: display });
    // the variant upload finished before the insert started
    expect(upload.mock.invocationCallOrder[2]).toBeLessThan(insert.mock.invocationCallOrder[0]);
  });

  it.each(['free', 'starter', 'growth'])(
    '%s: no variant work and no display_path in the insert',
    async (tier) => {
      event = { ...event, tier };
      const result = await run();
      expect(result.success).toBe(true);
      expect(createDisplayVariant).not.toHaveBeenCalled();
      expect(uploadedPaths()).toHaveLength(2);
      const payload = insert.mock.calls[0][0];
      expect(Object.keys(payload).sort()).toEqual(
        ['event_id', 'file_name', 'file_size', 'height', 'mime_type', 'storage_path', 'thumb_path', 'uploaded_by', 'uploader_name', 'width'].sort()
      );
    }
  );

  it('unlimited but unpaid: no variant', async () => {
    event = { ...event, is_paid: false, payment_status: 'pending_payment', created_by: 'g1' };
    await run();
    expect(createDisplayVariant).not.toHaveBeenCalled();
    expect(insert.mock.calls[0][0]).not.toHaveProperty('display_path');
  });

  it('variant creation failure still uploads the photo, without display_path', async () => {
    createDisplayVariant.mockRejectedValue(new Error('canvas'));
    const result = await run();
    expect(result.success).toBe(true);
    expect(insert.mock.calls[0][0]).not.toHaveProperty('display_path');
    expect(insert.mock.calls[0][0].thumb_path).toBeTruthy();
  });

  it('variant upload failure still uploads the photo, without display_path', async () => {
    upload.mockImplementation(async (path) =>
      path.endsWith('.display.jpg') ? { data: null, error: { status: 403, message: 'denied' } } : { data: {}, error: null }
    );
    const result = await run();
    expect(result.success).toBe(true);
    expect(insert.mock.calls[0][0]).not.toHaveProperty('display_path');
  });

  it('rolls back original, thumbnail and variant when the insert fails', async () => {
    insertResult = { error: new Error('db down') };
    const result = await run();
    expect(result.success).toBe(false);
    const [original, thumb, display] = uploadedPaths();
    expect(remove).toHaveBeenCalledWith([original, thumb, display]);
  });

  it('rollback for other tiers removes only original and thumbnail', async () => {
    event = { ...event, tier: 'growth' };
    insertResult = { error: new Error('db down') };
    await run();
    const [original, thumb] = uploadedPaths();
    expect(remove).toHaveBeenCalledWith([original, thumb]);
  });
});

describe('deletePhoto', () => {
  it('removes the original, thumbnail and display variant objects', async () => {
    const result = await deletePhoto('p1', 'e/a.jpg', 'e/a.jpg.thumb.jpg', 'e/a.jpg.display.jpg');
    expect(result.success).toBe(true);
    expect(remove).toHaveBeenCalledWith(['e/a.jpg', 'e/a.jpg.thumb.jpg', 'e/a.jpg.display.jpg']);
    expect(deleteEq).toHaveBeenCalledWith('id', 'p1');
  });

  it('still works without thumb/display paths', async () => {
    await deletePhoto('p1', 'e/a.jpg');
    expect(remove).toHaveBeenCalledWith(['e/a.jpg']);
  });
});
