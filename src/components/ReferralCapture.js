import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { captureReferralFromSearch } from '../utils/referralCode';

// Remembers a partner's `?ref=CODE` from whatever URL the visitor lands on.
// Read-only: it never navigates or rewrites the URL, so guest event links
// (`/?event=<id>`) behave exactly as before.
export function ReferralCapture() {
  const { search } = useLocation();
  useEffect(() => {
    captureReferralFromSearch(search);
  }, [search]);
  return null;
}
