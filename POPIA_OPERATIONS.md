# POPIA operations guide

Short, practical runbook for Valere's obligations under POPIA. This is an
internal working document, not legal advice; have an attorney review it.

## Who is who
- **Responsible party:** the business that decides why and how personal
  information is used. Fill in `RESPONSIBLE_PARTY` in `src/siteProfile.js`
  (legal name, address, Information Officer).
- **Information Officer:** one named person (the owner by default). Register
  them with the Information Regulator (free, online: inforegulator.org.za).
- **Operators** (they process on our behalf): Supabase, Vercel, Resend,
  Paystack, Google sign-in. Accept each provider's data-processing terms in
  its dashboard (Supabase, Vercel and Resend each publish a DPA) and keep a
  copy of the acceptance.

## Data requests (access, correction, deletion, objection)
1. Requests arrive at the contact email on the Privacy Policy.
2. Verify the sender is the account owner (reply from the account's email, or
   ask a question only they can answer). Never act on an unverified request.
3. Answer within **30 days**; say so in the first reply.
4. **Access:** run the queries below for their user id and send the result.
5. **Deletion:** delete their events (photos are removed from storage with
   them) and their account; keep only records the law requires (payment
   records). Tell them what was kept and why.
6. **Photo removal request from a guest/third party:** find the photo in the
   event's gallery, delete it, confirm by email. Ask the organizer if unsure.
7. Log each request (date, who, what, outcome) in a private note.

Where a person's data lives: `auth.users` (email, sign-in), `user_profiles`,
`events` (created_by), `event_access` (guest rows + display name), `photos`
(uploaded_by, uploader_name), `payments` (user_id), `error_logs`/`audit_logs`
(user_id; auto-deleted, see `log-retention-2026-12.sql`), `wedding_*` tables and
the `wedding-files` bucket (Wedding Planner), `event_nudges` (no personal data).

## Security breach (POPIA s22)
Treat any suspected unauthorised access to personal information as a breach.
1. **Contain:** rotate the exposed key/secret (Supabase service-role key,
   Paystack, Resend), revoke sessions, fix the hole (see `PAYMENT_SETUP.md`
   and the RLS files).
2. **Assess:** what data, how many people, since when (Supabase logs, `audit_logs`).
3. **Notify** the Information Regulator and the affected people **as soon as
   reasonably possible** after discovery, in writing: what happened, what data,
   what they should do, what we are doing. Use the Regulator's online breach form.
4. **Record** the incident and the fix. Review how it happened.

## Retention (must match the Privacy Policy)
- Photos: archived ~60 days after the event ends, zip emailed (7-day link),
  photos deleted; zip deleted 90 days later (`purge-expired-events`).
- Error logs 90 days, audit logs 12 months (`log-retention-2026-12.sql`).
- Event and payment records: kept for legal/accounting needs.
- If you change any period, change the policy text and `LEGAL_LAST_UPDATED` too.

## Direct marketing (s69)
Only the two payment-reminder emails exist today (about the person's own
unpaid event; each says reply "stop"). To record a "stop", insert both kinds
into `event_nudges` for that event (see `unpaid-event-nudges-2026-11.sql`).
Any other marketing email needs opt-in consent and an unsubscribe link.
