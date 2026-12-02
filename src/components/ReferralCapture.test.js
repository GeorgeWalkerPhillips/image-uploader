import '../testUtils/routerPolyfill';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { ReferralCapture } from './ReferralCapture';
import { getReferralCode } from '../utils/referralCode';

function Probe() {
  const l = useLocation();
  return <div data-testid="loc">{l.pathname + l.search}</div>;
}

const renderAt = (url) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <ReferralCapture />
      <Routes>
        <Route path="*" element={<Probe />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => localStorage.clear());

it('captures ?ref= from the home URL without changing the location', () => {
  renderAt('/?ref=lens12');
  expect(getReferralCode()).toBe('LENS12');
  expect(screen.getByTestId('loc')).toHaveTextContent('/?ref=lens12');
});

it('captures from any path and leaves guest event links untouched', () => {
  renderAt('/?event=abc-123&ref=LENS12');
  expect(getReferralCode()).toBe('LENS12');
  expect(screen.getByTestId('loc')).toHaveTextContent('/?event=abc-123&ref=LENS12');
});

it('ignores URLs without a valid ref', () => {
  renderAt('/camera?event=abc-123');
  expect(getReferralCode()).toBeNull();
});
