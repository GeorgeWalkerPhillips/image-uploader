import './testUtils/routerPolyfill';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import Partners, { APPLY_LOGIN_PATH } from './Partners';
import { referralLink } from './components/PartnerPanel';
import { useAuth } from './context/AuthContext';
import * as service from './services/referralService';
import { safeNextPath } from './utils/postAuthRedirect';
import { FAQ_ITEMS, PARTNERS_DESCRIPTION, PARTNERS_H1, PARTNERS_TITLE, PARTNERS_URL } from './partnersContent';
import { POSTS } from './blog/content';
import { BANNED, expectLinksResolve, expectSiteGraph, ldBlocks, metaContent } from './testUtils/seoHelpers';

jest.mock('./supabaseClient', () => ({ supabase: {} }));
jest.mock('react-toastify', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('./context/AuthContext', () => ({ useAuth: jest.fn() }));
jest.mock('qrcode.react', () => ({ QRCodeCanvas: ({ value }) => <canvas data-testid="qr" data-value={value} /> }));
jest.mock('./services/referralService', () => ({
  EMPTY_SUMMARY: { referred_events: 0, paid_events: 0, commission_owed_cents: 0, commission_paid_cents: 0, recent: [] },
  getMyPartner: jest.fn(),
  getMySummary: jest.fn(),
  applyForPartnership: jest.fn(),
}));

function Probe() {
  const l = useLocation();
  return <div data-testid="loc">{l.pathname + l.search}</div>;
}

const renderAt = (url = '/partners') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/partners" element={<Partners />} />
        <Route path="*" element={<Probe />} />
      </Routes>
    </MemoryRouter>
  );

const USER = { id: 'u1', email: 'ann@studio.co', user_metadata: {} };
const base = { id: 'p1', display_name: 'Lens Co', commission_bps: 1500 };

beforeEach(() => {
  jest.resetAllMocks();
  useAuth.mockReturnValue({ user: null, loading: false, signOut: jest.fn() });
  service.getMySummary.mockResolvedValue({
    referred_events: 3,
    paid_events: 2,
    commission_owed_cents: 5985,
    commission_paid_cents: 0,
    recent: [{ event_name: 'Candice Wedding', sale_cents: 39900, commission_cents: 5985, status: 'owed', created_at: '2026-11-02T10:00:00Z' }],
  });
});

describe('public page (signed out)', () => {
  it('has one h1, honest copy, FAQ JSON-LD equal to the rendered FAQ, and Organization by @id', () => {
    const { container } = renderAt();
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelectorAll('#how-heading ~ ol > li')).toHaveLength(3);
    expect(container.textContent).toMatch(/15%/);
    expect(container.textContent).not.toMatch(BANNED);
    const blocks = ldBlocks(container);
    expectSiteGraph(blocks);
    const faq = blocks.find((b) => b['@type'] === 'FAQPage');
    expect(faq.mainEntity.map((m) => m.name)).toEqual(FAQ_ITEMS.map((i) => i.q));
    FAQ_ITEMS.forEach((i) => expect(screen.getByRole('heading', { name: i.q })).toBeInTheDocument());
    expect(metaContent('link[rel="canonical"]') ?? document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(PARTNERS_URL);
    expectLinksResolve(container);
  });

  it('has intent-led SEO fields, the planned H2s, a described image and links to guides, posts and pricing', () => {
    expect(PARTNERS_TITLE.length).toBeLessThanOrEqual(60);
    expect(PARTNERS_DESCRIPTION.length).toBeLessThanOrEqual(155);
    expect(PARTNERS_TITLE).toMatch(/referral program South Africa/i);
    expect(PARTNERS_DESCRIPTION).toMatch(/earn commission referring couples/i);
    const { container } = renderAt();
    expect(container.querySelector('h1').textContent).toBe(PARTNERS_H1);
    const h2s = Array.from(container.querySelectorAll('main h2')).map((h) => h.textContent);
    ['How the referral commission works', 'Who the partner program is for', 'What couples get with Valere', 'How you get paid', 'Partner questions answered'].forEach((h) =>
      expect(h2s).toContain(h)
    );
    container.querySelectorAll('main img').forEach((img) => {
      expect(img.getAttribute('alt').length).toBeGreaterThan(20);
      expect(Number(img.getAttribute('width'))).toBeGreaterThan(0);
      expect(Number(img.getAttribute('height'))).toBeGreaterThan(0);
    });
    const hrefs = Array.from(container.querySelectorAll('main a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(expect.arrayContaining(['/guides', '/#pricing', '/blog']));
    POSTS.filter((p) => /photographer|client-guide/.test(p.slug)).forEach((p) => expect(hrefs).toContain(p.path));
    const crumb = ldBlocks(container).find((b) => b['@type'] === 'BreadcrumbList');
    expect(crumb.itemListElement.map((i) => i.name)).toEqual(['Home', 'Partners']);
  });

  it('sends Apply to login with a safe next that returns to ?apply=1', () => {
    renderAt();
    const link = screen.getByRole('link', { name: 'Apply to become a partner' });
    expect(link.getAttribute('href')).toBe(APPLY_LOGIN_PATH);
    const next = new URLSearchParams(APPLY_LOGIN_PATH.split('?')[1]).get('next');
    expect(next).toBe('/partners?apply=1');
    expect(safeNextPath(next)).toBe('/partners?apply=1');
    expect(service.getMyPartner).not.toHaveBeenCalled();
  });

  it('treats anonymous guest sessions as signed out', () => {
    useAuth.mockReturnValue({ user: { ...USER, is_anonymous: true }, loading: false });
    renderAt();
    expect(screen.getByRole('link', { name: 'Apply to become a partner' })).toBeInTheDocument();
    expect(service.getMyPartner).not.toHaveBeenCalled();
  });
});

describe('signed in, not a partner', () => {
  beforeEach(() => {
    useAuth.mockReturnValue({ user: USER, loading: false });
    service.getMyPartner.mockResolvedValue(null);
  });

  it('shows the form with the email prefilled and submits to the pending state', async () => {
    service.applyForPartnership.mockResolvedValue({ ...base, status: 'pending', code: null });
    renderAt('/partners?apply=1');
    const email = await screen.findByLabelText('Contact email');
    expect(email).toHaveValue('ann@studio.co');
    const name = screen.getByLabelText('Your name or business name');
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.type(name, 'Lens Co');
    await userEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(service.applyForPartnership).toHaveBeenCalledWith('Lens Co', 'ann@studio.co');
    expect(await screen.findByTestId('partner-pending')).toHaveTextContent(/review your application/);
    expect(screen.queryByTestId('qr')).toBeNull();
  });

  it('shows a friendly error and keeps the form when the apply fails', async () => {
    service.applyForPartnership.mockRejectedValue(new Error('We could not submit your application. Please try again.'));
    renderAt();
    await userEvent.type(await screen.findByLabelText('Your name or business name'), 'Lens Co');
    await userEvent.click(screen.getByRole('button', { name: 'Send application' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not submit/);
    expect(screen.getByLabelText('Contact email')).toBeInTheDocument();
  });
});

describe('signed in as a partner', () => {
  beforeEach(() => useAuth.mockReturnValue({ user: USER, loading: false }));

  it('pending: review message only, no code, link, QR or numbers', async () => {
    service.getMyPartner.mockResolvedValue({ ...base, status: 'pending', code: 'LENS12' });
    renderAt();
    expect(await screen.findByTestId('partner-pending')).toBeInTheDocument();
    expect(screen.queryByText('LENS12')).toBeNull();
    expect(screen.queryByTestId('qr')).toBeNull();
    expect(screen.queryByLabelText('Your link')).toBeNull();
    expect(service.getMySummary).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Contact email')).toBeNull();
  });

  it('suspended: inactive message, no code', async () => {
    service.getMyPartner.mockResolvedValue({ ...base, status: 'suspended', code: 'LENS12' });
    renderAt();
    expect(await screen.findByTestId('partner-suspended')).toBeInTheDocument();
    expect(screen.queryByText('LENS12')).toBeNull();
  });

  it('approved: code, link, QR, rate from the row and ZAR money', async () => {
    service.getMyPartner.mockResolvedValue({ ...base, status: 'approved', code: 'LENS12', commission_bps: 1250 });
    renderAt();
    expect(await screen.findByTestId('partner-approved')).toBeInTheDocument();
    expect(screen.getByText('LENS12')).toBeInTheDocument();
    expect(screen.getByLabelText('Your link')).toHaveValue(referralLink('LENS12'));
    expect(referralLink('LENS12', 'https://x.test')).toBe('https://x.test/?ref=LENS12');
    expect(screen.getByTestId('qr').dataset.value).toBe(referralLink('LENS12'));
    expect(screen.getByText('12.5%')).toBeInTheDocument();
    expect(await screen.findByText('Candice Wedding')).toBeInTheDocument();
    expect(screen.getAllByText(/R\s?59,85/).length).toBeGreaterThan(0);
    expect(screen.getByText(/R\s?399,00/)).toBeInTheDocument();
    expect(screen.getByText('Owed')).toBeInTheDocument();
  });
});
