import React from 'react';
import { Link } from 'react-router-dom';
import styles from './LegalPage.module.css';
import { CONTACT_EMAIL, LEGAL_LAST_UPDATED, RESPONSIBLE_PARTY } from './siteProfile';

// TODO before launch: confirm the contact email and legal/trading name
// below are correct for your business.
const TRADING_NAME = 'Valere';

function PrivacyPolicy() {
  return (
    <div className={styles.legalContainer}>
      <div className={styles.legalCard}>
        <Link to="/" className={styles.brand}>
          <img src="/valere_logo.png" alt="valere" />
        </Link>
        <h1>Privacy Policy</h1>
        <p className={styles.updatedAt}>Last updated: {LEGAL_LAST_UPDATED}</p>

        <p>
          {TRADING_NAME} ("Valere," "we," "us") provides a shared photo gallery
          service for weddings, parties, and other events. This policy explains
          what personal information we collect, why, and what rights you have
          over it. We're based in South Africa and handle personal information
          in line with the Protection of Personal Information Act (POPIA).
        </p>

        {(RESPONSIBLE_PARTY.legalName || RESPONSIBLE_PARTY.physicalAddress || RESPONSIBLE_PARTY.informationOfficer) && (
          <>
            <h2>Who is responsible</h2>
            <p>
              {RESPONSIBLE_PARTY.legalName && <>Responsible party: {RESPONSIBLE_PARTY.legalName}. </>}
              {RESPONSIBLE_PARTY.physicalAddress && <>Address: {RESPONSIBLE_PARTY.physicalAddress}. </>}
              {RESPONSIBLE_PARTY.informationOfficer && <>Information Officer: {RESPONSIBLE_PARTY.informationOfficer} ({CONTACT_EMAIL}).</>}
            </p>
          </>
        )}

        <h2>What we collect</h2>
        <ul>
          <li>
            <strong>Account holders (event organizers):</strong> your name, email
            address, and password (stored securely by our authentication
            provider, never in plain text).
          </li>
          <li>
            <strong>Event details:</strong> the event name, description, and
            dates you enter when creating an event.
          </li>
          <li>
            <strong>Guest uploads:</strong> photos guests upload to an event,
            the display name a guest chooses to enter (optional), and basic
            upload metadata (time, image dimensions).
          </li>
          <li>
            <strong>Payment information:</strong> for paid events, payments are
            processed directly by Paystack. We only store the transaction
            reference, amount, and status, never your card details.
          </li>
          <li>
            <strong>Technical logs:</strong> basic error and audit logs (e.g.
            login events, upload failures) used to diagnose problems, tied to
            your account ID, event ID, browser, and the page you were on.
          </li>
        </ul>

        <h2>The Wedding Planner</h2>
        <p>
          If you use the Wedding Planner, we also store what you and your
          partner or helpers enter: for example guest lists, tasks, budgets,
          quotes and supplier details, schedules, and files you upload. Only
          the couple (and helpers for tasks assigned to them) can see it. If
          you enter other people's details, such as guests or suppliers, you
          are responsible for having the right to do so. We keep Wedding
          Planner information until you ask us to delete it.
        </p>

        <h2>How we use it</h2>
        <p>
          To operate the service itself (creating events, uploading and
          displaying photos, processing payments), to keep the app secure
          (rate-limiting, fraud prevention, diagnosing bugs), and to
          communicate with you about your account and events (email
          confirmation, password resets, payment confirmations, photo download
          links, and, if you created an event but haven't paid for it yet, up
          to two reminders about that event). Reply &ldquo;stop&rdquo; to any
          reminder and we won't send another about that event.
        </p>

        <h2>Who we share it with</h2>
        <p>
          We use these service providers to run Valere. They process personal
          information on our behalf and only for that purpose:
        </p>
        <ul>
          <li>Supabase: database, sign-in and photo storage (servers in Frankfurt, Germany).</li>
          <li>Vercel: hosting of the website and app.</li>
          <li>Paystack: payment processing.</li>
          <li>Resend: sending our emails (confirmations, receipts, download links and reminders).</li>
          <li>Google: only if you choose &ldquo;Sign in with Google&rdquo;.</li>
        </ul>
        <p>
          Some of these providers handle information outside South Africa, for
          example in Europe and the United States. We don't sell personal
          information to anyone, and we don't share guest photos outside of
          the event they were uploaded to.
        </p>

        <h2>How long we keep it</h2>
        <p>
          <strong>Photos.</strong> Each event has an expiry date, 30 days after
          the event ends. About 30 days after that, we zip the event's photos,
          email the organizer a download link that works for 7 days, and then
          delete the photos from the live gallery. We delete the zip file 90
          days after we create it. An organizer can also delete an event and
          its photos at any time from their dashboard, or ask us to.
        </p>
        <p>
          <strong>Event and payment records.</strong> We keep the event record
          (name, dates, plan) and the payment reference, amount and status for
          as long as we need them to support you and to meet our legal and
          accounting obligations.
        </p>
        <p>
          <strong>Your account.</strong> We keep your name, email address and
          sign-in details while your account is active. Ask us to delete your
          account and we will, except for records we must keep by law.
        </p>
        <p>
          <strong>Technical logs.</strong> Error logs (which include your
          account ID, browser and the page you were on) are deleted after 90
          days. Sign-in and security audit records are deleted after 12 months.
        </p>

        <h2>Your rights</h2>
        <p>
          Under POPIA, you have the right to ask what personal information we
          hold about you, request corrections, request deletion, and object to
          certain processing. To exercise any of these, email us at{' '}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. You can also
          lodge a complaint with South Africa's Information Regulator if you
          believe your information has been mishandled.
        </p>

        <h2>Photos of other people</h2>
        <p>
          Because guests upload photos taken at real events, those photos may
          contain images of people other than the uploader. Anyone uploading
          to an event is responsible for only sharing photos they have the
          right to share, and event organizers are responsible for the guest
          list they invite to their event. Please only upload photos of
          children if a parent or guardian is happy for you to. If you appear
          in a photo and want it removed, email {CONTACT_EMAIL} and we'll
          remove it.
        </p>

        <h2>Cookies and local storage</h2>
        <p>
          We use your browser's local storage to remember your session (so
          you don't have to sign in every visit) and, for guests, to
          pre-fill the display name you entered last time. We don't use
          third-party advertising or tracking cookies.
        </p>

        <h2>Changes to this policy</h2>
        <p>
          We may update this policy from time to time. Material changes will
          be reflected by updating the date at the top of this page.
        </p>

        <h2>Contact</h2>
        <p>
          Questions about this policy or your personal information? Email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>

        <Link to="/" className={styles.backLink}>
          ← Back to home
        </Link>
      </div>
    </div>
  );
}

export default PrivacyPolicy;
