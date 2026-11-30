import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from './context/AuthContext';
import { Breadcrumb, ContentFooter, ContentHeader } from './components/ContentChrome';
import { FaqSection } from './guides/GuideBody';
import { PartnerPanel } from './components/PartnerPanel';
import { Spinner } from './components/Spinner';
import { JsonLd } from './seo/JsonLd';
import { usePageMeta } from './seo/usePageMeta';
import { siteGraph } from './siteProfile';
import { applyForPartnership, EMPTY_SUMMARY, getMyPartner, getMySummary } from './services/referralService';
import {
  BREADCRUMB_JSON_LD,
  COMMISSION_PERCENT,
  COUPLE_BENEFITS,
  FAQ_ITEMS,
  FAQ_JSON_LD,
  PARTNERS_DESCRIPTION,
  PARTNERS_H1,
  PARTNERS_INTRO,
  PARTNERS_JSON_LD,
  PARTNERS_KEYWORDS,
  PARTNERS_OG_IMAGE,
  PARTNERS_TITLE,
  PARTNERS_URL,
  PARTNER_AUDIENCE,
  PARTNER_POINTS,
  PARTNER_STEPS,
  PAYOUT_TEXT,
} from './partnersContent';
import { postBySlug } from './blog/content';
import { PLAN_SUMMARY } from './guides/content';
import chrome from './components/ContentChrome.module.css';
import styles from './Partners.module.css';

const PARTNER_POSTS = ['wedding-photographer-extra-income-guest-photos', 'guest-photo-qr-code-client-guide-checklist'].map(postBySlug);

const META = {
  title: PARTNERS_TITLE,
  description: PARTNERS_DESCRIPTION,
  url: PARTNERS_URL,
  keywords: PARTNERS_KEYWORDS,
  image: PARTNERS_OG_IMAGE,
};

// Where sign-in returns to. Encoded because it carries its own query string.
export const APPLY_LOGIN_PATH = `/login?mode=signup&next=${encodeURIComponent('/partners?apply=1')}`;

function Partners() {
  usePageMeta(META);
  const { user } = useAuth();
  // Anonymous camera-guest sessions are NOT accounts: treat as signed out.
  const signedIn = !!user && !user.is_anonymous;
  const userId = signedIn ? user.id : null;
  const [searchParams] = useSearchParams();
  const wantsApply = searchParams.get('apply') === '1';

  // undefined = still loading, null = not a partner, object = partner row
  const [partner, setPartner] = useState(undefined);
  const [summary, setSummary] = useState(EMPTY_SUMMARY);
  const [summaryLoading, setSummaryLoading] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState(null);
  const busyRef = useRef(false);
  const nameRef = useRef(null);

  useEffect(() => {
    if (!userId) {
      setPartner(undefined);
      return undefined;
    }
    let cancelled = false;
    setPartner(undefined);
    getMyPartner().then((p) => {
      if (!cancelled) setPartner(p);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const isApproved = partner?.status === 'approved';
  useEffect(() => {
    if (!isApproved) return undefined;
    let cancelled = false;
    setSummaryLoading(true);
    getMySummary().then((s) => {
      if (cancelled) return;
      setSummary(s);
      setSummaryLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [isApproved]);

  // Prefill the contact email from the account.
  useEffect(() => {
    if (user?.email) setEmail((prev) => prev || user.email);
  }, [user]);

  // Came back from sign-in with ?apply=1: take them to the form.
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!wantsApply || focusedRef.current || partner !== null || !nameRef.current) return;
    focusedRef.current = true;
    nameRef.current.scrollIntoView?.({ block: 'center' });
    nameRef.current.focus({ preventScroll: true });
  }, [wantsApply, partner]);

  const submit = useCallback(
    async (e) => {
      e.preventDefault();
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setFormError(null);
      try {
        const p = await applyForPartnership(name, email);
        setPartner(p);
        toast.success('Application received.');
      } catch (err) {
        setFormError(err.message || 'We could not submit your application. Please try again.');
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [name, email]
  );

  const showPanel = signedIn && !!partner;
  const showForm = signedIn && partner === null;

  return (
    <div className={chrome.page}>
      <JsonLd data={siteGraph()} />
      <JsonLd data={PARTNERS_JSON_LD} />
      <JsonLd data={FAQ_JSON_LD} />
      <JsonLd data={BREADCRUMB_JSON_LD} />
      <ContentHeader />
      <main className={chrome.main}>
        <Breadcrumb trail={[{ label: 'Home', to: '/' }, { label: 'Partners' }]} />
        <p className={chrome.eyebrow}>Valere Partners</p>
        <h1>{PARTNERS_H1}</h1>
        <p className={chrome.lead}>{PARTNERS_INTRO}</p>

        {showPanel && (
          <section id="dashboard" aria-labelledby="dashboard-heading" className={styles.flush}>
            <PartnerPanel partner={partner} summary={summary} summaryLoading={summaryLoading} />
          </section>
        )}

        {!signedIn && (
          <p>
            <Link to={APPLY_LOGIN_PATH} className={styles.cta}>
              Apply to become a partner
            </Link>
          </p>
        )}
        {signedIn && partner === undefined && (
          <p className={styles.loading} role="status">
            <Spinner size="small" /> Checking your partner account...
          </p>
        )}

        {showForm && (
          <section id="apply" aria-labelledby="apply-heading" className={styles.flush}>
            <form className={styles.form} onSubmit={submit} noValidate>
              <h2 id="apply-heading">Apply to become a partner</h2>
              <label htmlFor="partner-name">Your name or business name</label>
              <input
                id="partner-name"
                ref={nameRef}
                type="text"
                autoComplete="organization"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              <label htmlFor="partner-email">Contact email</label>
              <input
                id="partner-email"
                type="email"
                autoComplete="email"
                inputMode="email"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              {formError && (
                <p role="alert" className={styles.error}>
                  {formError}
                </p>
              )}
              <button type="submit" className={styles.cta} disabled={busy}>
                {busy ? 'Sending...' : 'Send application'}
              </button>
              <p className={styles.fine}>We approve each partner by hand, so it can take a little while to hear back.</p>
            </form>
          </section>
        )}

        <section aria-labelledby="how-heading">
          <h2 id="how-heading">How the referral commission works</h2>
          <ol>
            {PARTNER_STEPS.map((s) => (
              <li key={s.title}>
                <strong>{s.title}.</strong> {s.text}
              </li>
            ))}
          </ol>
          <ul>
            {PARTNER_POINTS.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="who-heading">
          <h2 id="who-heading">Who the partner program is for</h2>
          {PARTNER_AUDIENCE.map((a) => (
            <React.Fragment key={a.title}>
              <h3>{a.title}</h3>
              <p>{a.text}</p>
            </React.Fragment>
          ))}
        </section>

        <section aria-labelledby="couples-heading">
          <h2 id="couples-heading">What couples get with Valere</h2>
          <img
            className={styles.photo}
            src="/qr-table-stand.jpg"
            alt="A Valere table card on a wedding reception table with a QR code and the words Share your memories"
            width="1080"
            height="1350"
            loading="lazy"
          />
          <ul>
            {COUPLE_BENEFITS.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          <p>What couples pay, one time per event and with no subscription:</p>
          <ul>
            {PLAN_SUMMARY.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p>
            Full details are in the <Link to="/#pricing">pricing section</Link>. Free events do not earn commission.
          </p>
        </section>

        <section aria-labelledby="paid-heading">
          <h2 id="paid-heading">How you get paid</h2>
          {PAYOUT_TEXT.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </section>

        <FaqSection faq={FAQ_ITEMS} heading="Partner questions answered" />

        <section aria-labelledby="read-heading">
          <h2 id="read-heading">Guides for photographers and planners</h2>
          <ul>
            {PARTNER_POSTS.map((post) => (
              <li key={post.slug}>
                <Link to={post.path}>{post.h1}</Link>
              </li>
            ))}
            <li>
              <Link to="/guides">Wedding guides</Link>, including{' '}
              <Link to="/guides/collect-wedding-guest-photos-qr-code">how to collect guest photos with a QR code</Link>
            </li>
            <li>
              <Link to="/blog">All blog posts</Link>
            </li>
          </ul>
          <p>
            Not a partner? See <Link to="/#pricing">event pricing</Link> or <Link to="/about">what Valere is</Link>. Partners earn{' '}
            {COMMISSION_PERCENT}% of each paid event.
          </p>
        </section>
      </main>
      <ContentFooter />
    </div>
  );
}

export default Partners;
