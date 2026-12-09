import './testUtils/routerPolyfill';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import AdminEventManager from './AdminEventManager';
import { initializePaystackTransaction } from './services/paystackService';

const mockEvents = { current: [] };

jest.mock('./supabaseClient', () => ({
  supabase: {
    // Only reached by the live slideshow panel of paid Whole Reel cards.
    rpc: () => {
      const result = { data: { enabled: false }, error: null };
      const p = Promise.resolve(result);
      p.single = () => Promise.resolve(result);
      return p;
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => Promise.resolve({ data: mockEvents.current, error: null }),
        }),
      }),
    }),
  },
}));
jest.mock('react-toastify', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
// Stable reference: fetchEvents depends on `user`, a fresh object would refetch every render.
jest.mock('./context/AuthContext', () => {
  const value = { user: { id: 'u1', email: 'a@b.co' } };
  return { useAuth: () => value };
});
jest.mock('./services/paystackService', () => ({
  initializePaystackTransaction: jest.fn(),
  verifyPaystackPayment: jest.fn(),
}));
jest.mock('./services/emailService', () => ({ sendEventCreatedEmail: jest.fn() }));
jest.mock('./services/errorLogger', () => ({ logError: jest.fn() }));
jest.mock('./services/referralService', () => ({ attributeNewEvent: jest.fn() }));
jest.mock('./analytics/analytics', () => ({ trackEvent: jest.fn(), trackPurchaseOnce: jest.fn() }));
jest.mock('./utils/downloadPhotos', () => ({ downloadPhotosAsZip: jest.fn() }));
jest.mock('qrcode.react', () => ({ QRCodeCanvas: () => null, QRCodeSVG: () => null }));
jest.mock('jspdf', () => function jsPDF() {});
jest.mock('./components/PricingModal', () => ({ PricingModal: () => null }));
jest.mock('./components/UserBadge', () => ({ UserBadge: () => null }));

const { trackEvent } = require('./analytics/analytics');

const future = '2099-01-01T00:00:00Z';
const mkEvent = (id, extra = {}) => ({
  id,
  name: `Event ${id}`,
  description: '',
  tier: 'starter',
  payment_status: 'pending_payment',
  is_paid: false,
  start_date: future,
  end_date: future,
  expiry_date: future,
  guest_cap: 20,
  photo_cap_per_guest: 10,
  ...extra,
});

function Probe() {
  const l = useLocation();
  return <div data-testid="loc">{l.pathname + l.search}</div>;
}

const renderAt = (url) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <AdminEventManager />
      <Probe />
    </MemoryRouter>
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockEvents.current = [mkEvent('e1')];
  initializePaystackTransaction.mockResolvedValue({});
});

describe('recovery discount code', () => {
  it('strips the code from the URL and passes it to initialize for the owner\'s unpaid event', async () => {
    renderAt('/admin?event=e1&code=abcdef0123456789abcdef0123456789');
    expect(await screen.findByText(/recovery offer is applied/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent(/^\/admin$/));

    await userEvent.click(screen.getByRole('button', { name: /complete payment/i }));
    await waitFor(() => expect(initializePaystackTransaction).toHaveBeenCalled());
    expect(initializePaystackTransaction.mock.calls[0][5]).toBe('abcdef0123456789abcdef0123456789');
  });

  it('ignores a code for an event that is not the user\'s', async () => {
    renderAt('/admin?event=someone-else&code=abcdef0123456789abcdef0123456789');
    await screen.findByText('Event e1');
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent(/^\/admin$/));
    expect(screen.queryByText(/recovery offer/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /complete payment/i }));
    await waitFor(() => expect(initializePaystackTransaction).toHaveBeenCalled());
    expect(initializePaystackTransaction.mock.calls[0][5]).toBeUndefined();
  });

  it('ignores a code for an already paid event', async () => {
    mockEvents.current = [mkEvent('e1', { payment_status: 'paid', is_paid: true })];
    renderAt('/admin?event=e1&code=abcdef0123456789abcdef0123456789');
    await screen.findByText('Event e1');
    expect(screen.queryByText(/recovery offer/i)).not.toBeInTheDocument();
  });

  it('on invalid_discount toasts, clears the code and does not retry at full price', async () => {
    const err = Object.assign(new Error('x'), { code: 'invalid_discount' });
    initializePaystackTransaction.mockRejectedValueOnce(err);
    renderAt('/admin?event=e1&code=abcdef0123456789abcdef0123456789');
    await userEvent.click(await screen.findByRole('button', { name: /complete payment/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/expired or was already used/i)));
    expect(initializePaystackTransaction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/recovery offer is applied/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /complete payment/i }));
    await waitFor(() => expect(initializePaystackTransaction).toHaveBeenCalledTimes(2));
    expect(initializePaystackTransaction.mock.calls[1][5]).toBeUndefined();
  });

  it('omits the begin_checkout value when a code is used', async () => {
    initializePaystackTransaction.mockResolvedValueOnce({ authorization_url: 'about:blank#x' });
    renderAt('/admin?event=e1&code=abcdef0123456789abcdef0123456789');
    await userEvent.click(await screen.findByRole('button', { name: /complete payment/i }));
    await waitFor(() => expect(trackEvent).toHaveBeenCalledWith('begin_checkout', { tier: 'starter' }));
  });
});

describe('live slideshow on event cards', () => {
  it('shows the included-with line (no button) for events that are not paid Whole Reel', async () => {
    mockEvents.current = [mkEvent('e1', { tier: 'growth', is_paid: true, payment_status: 'completed' })];
    renderAt('/admin');
    expect(await screen.findByText('Live slideshow is included with The Whole Reel')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
  });

  it('offers Turn on for a paid Whole Reel event', async () => {
    mockEvents.current = [mkEvent('e1', { tier: 'unlimited', is_paid: true, payment_status: 'completed' })];
    renderAt('/admin');
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeInTheDocument();
    expect(screen.queryByText('Live slideshow is included with The Whole Reel')).toBeNull();
  });
});
