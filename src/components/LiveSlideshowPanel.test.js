import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'react-toastify';
import { LiveSlideshowPanel } from './LiveSlideshowPanel';
import { supabase } from '../supabaseClient';

jest.mock('../supabaseClient', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('react-toastify', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }) => <svg data-testid="slideshow-qr" data-value={value} />,
}));

const TOKEN = 'b'.repeat(64);
const wholeReel = { id: 'e1', tier: 'unlimited', is_paid: true };

let settings;
let rpc;
const rpcCalls = (name) => supabase.rpc.mock.calls.filter((c) => c[0] === name);

// `.rpc(...)` is both awaited directly and chained with `.single()`.
const rpcResult = (value) => {
  const p = Promise.resolve(value);
  p.single = () => Promise.resolve(value);
  return p;
};

beforeEach(() => {
  settings = { enabled: false, token: null, hold_new: false, seconds_per_photo: 8, show_qr: true };
  rpc = {
    get_slideshow_settings: jest.fn(() => rpcResult({ data: settings, error: null })),
    enable_slideshow: jest.fn(() => rpcResult({ data: TOKEN, error: null })),
    update_slideshow_settings: jest.fn(() => rpcResult({ data: null, error: null })),
    disable_slideshow: jest.fn(() => rpcResult({ data: null, error: null })),
  };
  supabase.rpc.mockImplementation((name, args) => rpc[name](args));
  jest.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('LiveSlideshowPanel', () => {
  it.each([
    ['free tier', { tier: 'free', is_paid: false }],
    ['Gathering', { tier: 'starter', is_paid: true }],
    ['Big Day', { tier: 'growth', is_paid: true }],
    ['Whole Reel not yet paid', { tier: 'unlimited', is_paid: false }],
  ])('shows a single line and no controls for %s', (_name, extra) => {
    const { container } = render(<LiveSlideshowPanel event={{ id: 'x', ...extra }} />);
    expect(screen.getByText('Live slideshow is included with The Whole Reel')).toBeInTheDocument();
    expect(container.querySelectorAll('button, a, input').length).toBe(0);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('offers Turn on when not yet enabled, then shows the link, QR and warning', async () => {
    render(<LiveSlideshowPanel event={wholeReel} />);
    const turnOn = await screen.findByRole('button', { name: 'Turn on' });
    expect(rpcCalls('get_slideshow_settings')[0][1]).toEqual({ p_event_id: 'e1' });

    await userEvent.click(turnOn);
    expect(rpc.enable_slideshow).toHaveBeenCalledWith({ p_event_id: 'e1' });

    const link = `${window.location.origin}/live#t=${TOKEN}`;
    expect(await screen.findByLabelText('Slideshow link')).toHaveValue(link);
    expect(screen.getByTestId('slideshow-qr')).toHaveAttribute('data-value', link);
    expect(screen.getByText(/Anyone with this link can see this event's photos on screen/)).toBeInTheDocument();
    const open = screen.getByRole('link', { name: 'Open on this device' });
    expect(open).toHaveAttribute('href', link);
    expect(open).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('copies the link', async () => {
    settings = { ...settings, enabled: true, token: TOKEN };
    const writeText = jest.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<LiveSlideshowPanel event={wholeReel} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/live#t=${TOKEN}`);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('saves each setting straight away through update_slideshow_settings', async () => {
    settings = { ...settings, enabled: true, token: TOKEN };
    render(<LiveSlideshowPanel event={wholeReel} />);

    await userEvent.click(await screen.findByLabelText('Hold new photos for my approval'));
    expect(rpc.update_slideshow_settings).toHaveBeenLastCalledWith({
      p_event_id: 'e1', p_hold_new: true, p_seconds_per_photo: 8, p_show_qr: true,
    });

    await userEvent.selectOptions(screen.getByLabelText('Seconds per photo'), '12');
    expect(rpc.update_slideshow_settings).toHaveBeenLastCalledWith({
      p_event_id: 'e1', p_hold_new: true, p_seconds_per_photo: 12, p_show_qr: true,
    });

    await userEvent.click(screen.getByLabelText('Show join QR on screen'));
    expect(rpc.update_slideshow_settings).toHaveBeenLastCalledWith({
      p_event_id: 'e1', p_hold_new: true, p_seconds_per_photo: 12, p_show_qr: false,
    });
    expect(screen.getByLabelText('Show join QR on screen')).not.toBeChecked();
  });

  it('reverts a setting and says so when saving fails', async () => {
    settings = { ...settings, enabled: true, token: TOKEN };
    rpc.update_slideshow_settings.mockImplementation(() => rpcResult({ data: null, error: { message: 'nope' } }));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<LiveSlideshowPanel event={wholeReel} />);
    const box = await screen.findByLabelText('Hold new photos for my approval');
    await userEvent.click(box);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(box).not.toBeChecked());
  });

  it('Turn off disables the slideshow and returns to Turn on', async () => {
    settings = { ...settings, enabled: true, token: TOKEN };
    render(<LiveSlideshowPanel event={wholeReel} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(rpc.disable_slideshow).toHaveBeenCalledWith({ p_event_id: 'e1' });
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Slideshow link')).toBeNull();
  });

  it('does nothing when Turn off is not confirmed', async () => {
    settings = { ...settings, enabled: true, token: TOKEN };
    window.confirm.mockReturnValue(false);
    render(<LiveSlideshowPanel event={wholeReel} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    expect(rpc.disable_slideshow).not.toHaveBeenCalled();
  });

  it('New link calls enable_slideshow again and swaps the link', async () => {
    settings = { ...settings, enabled: true, token: TOKEN };
    const fresh = 'c'.repeat(64);
    rpc.enable_slideshow.mockImplementation(() => rpcResult({ data: fresh, error: null }));
    render(<LiveSlideshowPanel event={wholeReel} />);
    const input = await screen.findByLabelText('Slideshow link');
    expect(input).toHaveValue(`${window.location.origin}/live#t=${TOKEN}`);

    await userEvent.click(screen.getByRole('button', { name: 'New link' }));
    expect(window.confirm.mock.calls[0][0]).toMatch(/stops working straight away/);
    expect(rpc.enable_slideshow).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(input).toHaveValue(`${window.location.origin}/live#t=${fresh}`));
    expect(screen.getByTestId('slideshow-qr')).toHaveAttribute('data-value', expect.stringContaining(fresh));
  });

  it('shows a retry when the settings cannot be loaded', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    rpc.get_slideshow_settings.mockImplementationOnce(() => rpcResult({ data: null, error: { message: 'x' } }));
    render(<LiveSlideshowPanel event={wholeReel} />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await userEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeInTheDocument();
  });

  it('reports a failure to turn on', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    rpc.enable_slideshow.mockImplementation(() => rpcResult({ data: null, error: { message: 'not eligible' } }));
    render(<LiveSlideshowPanel event={wholeReel} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeInTheDocument();
  });
});
