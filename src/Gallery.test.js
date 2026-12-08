import './testUtils/routerPolyfill';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Gallery from './Gallery';
import { supabase } from './supabaseClient';

jest.mock('./supabaseClient', () => ({
  supabase: { from: jest.fn(), rpc: jest.fn(), storage: { from: jest.fn() } },
}));
jest.mock('react-toastify', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('./context/AuthContext', () => {
  const value = { user: { id: 'owner-1' } };
  return { useAuth: () => value };
});
jest.mock('./components/BottomNav', () => ({ BottomNav: () => null }));
jest.mock('./components/UserBadge', () => ({ UserBadge: () => null }));
jest.mock('./services/uploadService', () => ({
  getPublicPhotoUrl: (p) => `https://cdn.test/${p}`,
  backfillThumbnail: jest.fn(async () => null),
}));
jest.mock('./utils/downloadPhotos', () => ({ downloadPhotosAsZip: jest.fn() }));

const PHOTOS = [
  { id: 'p1', storage_path: 'e1/p1.jpg', thumb_path: 'e1/p1.jpg.thumb.jpg', uploaded_at: '2026-12-08T10:00:00Z', width: 1, height: 1, uploader_name: null },
  { id: 'p2', storage_path: 'e1/p2.jpg', thumb_path: 'e1/p2.jpg.thumb.jpg', uploaded_at: '2026-12-08T10:01:00Z', width: 1, height: 1, uploader_name: null },
];

let eventRow;
let photoSelects;
let updates;
let removed;
let hiddenRows;
let settingsRow;

const chain = (result) => {
  const c = {};
  ['eq', 'order', 'range', 'select', 'is'].forEach((m) => { c[m] = () => c; });
  c.single = async () => result;
  c.maybeSingle = async () => result;
  c.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return c;
};

beforeEach(() => {
  eventRow = { tier: 'unlimited', is_paid: true };
  photoSelects = [];
  updates = [];
  removed = [];
  hiddenRows = [];
  settingsRow = { enabled: true, hold_new: false };
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  supabase.rpc.mockImplementation((name) => {
    const c = chain(
      name === 'get_public_event_info'
        ? { data: { name: 'Wedding', created_by: 'owner-1' }, error: null }
        : { data: settingsRow, error: null }
    );
    return c;
  });
  supabase.storage.from.mockReturnValue({
    remove: async (paths) => { removed.push(paths); return { error: null }; },
  });
  supabase.from.mockImplementation((table) => {
    if (table === 'events') return chain({ data: eventRow, error: null });
    return {
      select: (cols) => {
        photoSelects.push(cols);
        if (cols.includes('thumb_path')) return chain({ data: PHOTOS, error: null });
        if (cols === 'id') return chain({ data: hiddenRows, error: null });
        return chain({ data: { display_path: 'e1/p1.jpg.display.jpg' }, error: null });
      },
      update: (patch) => {
        updates.push(patch);
        return chain({ error: null });
      },
      delete: () => chain({ error: null }),
    };
  });
});

const renderGallery = () =>
  render(
    <MemoryRouter initialEntries={['/gallery?event=e1']}>
      <Gallery />
    </MemoryRouter>
  );

describe('Gallery live slideshow moderation', () => {
  it('never selects slideshow columns for the main photo query', async () => {
    renderGallery();
    await waitFor(() => expect(photoSelects.length).toBeGreaterThan(0));
    const main = photoSelects.find((c) => c.includes('thumb_path'));
    expect(main).not.toMatch(/slideshow|display_path/);
  });

  it('does not touch slideshow columns or RPCs for an event that is not eligible', async () => {
    eventRow = { tier: 'growth', is_paid: true };
    renderGallery();
    await screen.findAllByAltText(/photo-/);
    await waitFor(() => expect(supabase.from).toHaveBeenCalledWith('events'));
    expect(screen.queryByText('Hide from slideshow')).toBeNull();
    expect(supabase.rpc.mock.calls.map((c) => c[0])).not.toContain('get_slideshow_settings');
    expect(photoSelects.every((c) => !/slideshow/.test(c))).toBe(true);
  });

  it('owner of an eligible event can hide a photo from the slideshow', async () => {
    renderGallery();
    const buttons = await screen.findAllByRole('button', { name: 'Hide from slideshow' });
    await userEvent.click(buttons[0]);
    await waitFor(() => expect(updates).toEqual([{ slideshow_approved: false }]));
    expect((await screen.findAllByRole('button', { name: 'Show in slideshow' })).length).toBe(1);
  });

  it('shows "Show in slideshow" for hidden photos and approves them', async () => {
    hiddenRows = [{ id: 'p1' }];
    renderGallery();
    const show = await screen.findByRole('button', { name: 'Show in slideshow' });
    await userEvent.click(show);
    await waitFor(() => expect(updates).toEqual([{ slideshow_approved: true }]));
  });

  it('offers an Awaiting approval queue with Approve when new photos are held', async () => {
    settingsRow = { enabled: true, hold_new: true };
    hiddenRows = [{ id: 'p2' }];
    renderGallery();
    await userEvent.click(await screen.findByRole('button', { name: /Awaiting approval \(1\)/ }));
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(updates).toEqual([{ slideshow_approved: true }]));
    expect(await screen.findByText('No photos are waiting for approval.')).toBeInTheDocument();
  });

  it('has no approval queue when approval is off', async () => {
    renderGallery();
    await screen.findAllByRole('button', { name: 'Hide from slideshow' });
    expect(screen.queryByRole('button', { name: /Awaiting approval/ })).toBeNull();
  });

  it('deleting a photo also removes its display variant', async () => {
    renderGallery();
    await screen.findAllByRole('button', { name: 'Hide from slideshow' });
    const del = screen.getAllByTitle('Delete photo')[0];
    await userEvent.click(del);
    await waitFor(() => expect(removed.length).toBe(1));
    expect(removed[0]).toEqual(['e1/p1.jpg', 'e1/p1.jpg.thumb.jpg', 'e1/p1.jpg.display.jpg']);
  });

  it('deleting a photo on a non-eligible event removes only original and thumbnail', async () => {
    eventRow = { tier: 'free', is_paid: false };
    renderGallery();
    await screen.findAllByAltText(/photo-/);
    await userEvent.click(screen.getAllByTitle('Delete photo')[0]);
    await waitFor(() => expect(removed.length).toBe(1));
    expect(removed[0]).toEqual(['e1/p1.jpg', 'e1/p1.jpg.thumb.jpg']);
  });
});
