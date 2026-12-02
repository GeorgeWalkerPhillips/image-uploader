import React from 'react';
import { render, screen } from '@testing-library/react';
import { GuestNamePrompt } from './GuestNamePrompt';

test('tells guests their photos are shared and links to the privacy policy', () => {
  render(<GuestNamePrompt open onSubmit={() => {}} onSkip={() => {}} />);
  expect(screen.getByText(/shared with the host of this event/i)).toBeTruthy();
  const link = screen.getByRole('link', { name: /privacy policy/i });
  expect(link.getAttribute('href')).toBe('/privacy');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toMatch(/noopener/);
});

test('renders nothing when closed', () => {
  const { container } = render(<GuestNamePrompt open={false} onSubmit={() => {}} onSkip={() => {}} />);
  expect(container.firstChild).toBeNull();
});
