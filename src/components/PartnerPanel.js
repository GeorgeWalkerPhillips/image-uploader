import React, { useCallback, useRef } from 'react';
import { toast } from 'react-toastify';
import { QRCodeCanvas } from 'qrcode.react';
import { formatPrice } from '../services/pricingTiers';
import styles from './PartnerPanel.module.css';

// Shown to a signed-in referral partner. Only an 'approved' partner ever sees
// the code, link or QR; pending and suspended partners get a status message.
// The server decides status and amounts; this only displays them.

export const referralLink = (code, origin = window.location.origin) => `${origin}/?ref=${code}`;

const money = (cents) => formatPrice(cents, 'ZAR');

const ratePercent = (bps) => {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '')}%`;
};

const dateText = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
};

export const commissionStatusLabel = (status) => {
  const s = String(status || '').toLowerCase();
  if (s === 'paid') return 'Paid';
  if (s === 'owed' || s === 'pending' || s === 'approved' || s === 'accrued') return 'Owed';
  if (s === 'void' || s === 'voided' || s === 'cancelled' || s === 'reversed') return 'Cancelled';
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Owed';
};

export function PartnerPanel({ partner, summary, summaryLoading }) {
  const qrWrap = useRef(null);
  const approved = partner.status === 'approved' && !!partner.code;
  const link = approved ? referralLink(partner.code) : '';

  const copyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copied!');
    } catch {
      toast.error('Could not copy. Select the link and copy it by hand.');
    }
  }, [link]);

  const downloadQr = useCallback(() => {
    const canvas = qrWrap.current?.querySelector('canvas');
    if (!canvas) return;
    try {
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `valere-partner-${partner.code}.png`;
      a.click();
    } catch {
      toast.error('Could not save the QR code. Take a screenshot instead.');
    }
  }, [partner.code]);

  if (partner.status === 'pending') {
    return (
      <div className={styles.card} role="status" data-testid="partner-pending">
        <h2 id="dashboard-heading">Application received</h2>
        <p>
          Thanks, {partner.display_name}. We will review your application and email you once it is approved. Your
          link and QR code appear here after that.
        </p>
      </div>
    );
  }

  if (partner.status !== 'approved') {
    return (
      <div className={styles.card} role="status" data-testid="partner-suspended">
        <h2 id="dashboard-heading">Partner account not active</h2>
        <p>Your partner account is not active at the moment, so referrals are paused. Contact us if you have questions.</p>
      </div>
    );
  }

  return (
    <div className={styles.card} data-testid="partner-approved">
      <h2 id="dashboard-heading">Your partner dashboard</h2>
      <p className={styles.sub}>
        <span className={styles.badge}>Approved</span> {partner.display_name} &middot; commission rate{' '}
        <strong>{ratePercent(partner.commission_bps)}</strong> of each paid event
      </p>

      <div className={styles.shareRow}>
        <div className={styles.qr} ref={qrWrap}>
          <QRCodeCanvas value={link} size={160} marginSize={2} level="M" />
        </div>
        <div className={styles.shareText}>
          <p className={styles.label}>Your code</p>
          <p className={styles.code}>{partner.code}</p>
          <label className={styles.label} htmlFor="partner-link">Your link</label>
          <input id="partner-link" className={styles.linkInput} readOnly value={link} onFocus={(e) => e.target.select()} />
          <div className={styles.buttons}>
            <button type="button" className={styles.btn} onClick={copyLink}>Copy link</button>
            <button type="button" className={styles.btnGhost} onClick={downloadQr}>Save QR code</button>
          </div>
        </div>
      </div>

      <h3>Your referrals</h3>
      {summaryLoading ? (
        <p className={styles.sub}>Loading...</p>
      ) : (
        <>
          <dl className={styles.stats}>
            <div><dt>Referred events</dt><dd>{summary.referred_events}</dd></div>
            <div><dt>Paid events</dt><dd>{summary.paid_events}</dd></div>
            <div><dt>Commission owed</dt><dd>{money(summary.commission_owed_cents)}</dd></div>
            <div><dt>Commission paid</dt><dd>{money(summary.commission_paid_cents)}</dd></div>
          </dl>
          <p className={styles.note}>Payouts are made monthly by EFT.</p>
          {summary.recent.length === 0 ? (
            <p className={styles.sub}>No referred events yet. They appear here once a couple you referred creates one.</p>
          ) : (
            <ul className={styles.recent} aria-label="Recent referred events">
              {summary.recent.map((r, i) => (
                <li key={`${r.created_at}-${i}`}>
                  <div>
                    <strong>{r.event_name || 'Event'}</strong>
                    <span className={styles.date}>{dateText(r.created_at)}</span>
                  </div>
                  <div className={styles.amounts}>
                    <span>Sale {money(r.sale_cents)}</span>
                    <span>Commission {money(r.commission_cents)}</span>
                    <span className={styles.status}>{commissionStatusLabel(r.status)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export default PartnerPanel;
