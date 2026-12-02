# Referral program (photographers) - operations guide

Database side: `referral-partners-2026-11.sql` (check with `referral-partners.verify.sql`).
Rules: commission is a percentage of the sale (default 15% = 1500 bps, per partner, 0..5000),
paid by manual EFT, no client discount, the owner approves every partner, free-tier events
earn nothing. All statements below are run by hand in the Supabase SQL Editor (as postgres).

How it works: a photographer signs in (non-anonymous) and applies (`apply_referral_partner`),
which creates a `pending` row with a server-generated code. Until approved the code does
nothing. A client attributes their unpaid, non-free event to a code (`attribute_event_referral`,
write-once, no self-referral). When the event flips to paid, a trigger records a commission
from the succeeded `payments` row IF the partner is `approved` at that moment. Approve
partners BEFORE their referred events are paid: approving later does not back-pay.

## Approve a partner

```sql
select id, display_name, contact_email, code, status, created_at
  from public.referral_partners where status = 'pending' order by created_at;

update public.referral_partners set status = 'approved' where id = '<partner id>';
-- suspend (stops new commissions; existing owed rows stay):
-- update public.referral_partners set status = 'suspended' where id = '<partner id>';
```

## Change a partner's rate

The rate is read when an event is paid, so a change applies to future sales only.

```sql
update public.referral_partners set commission_bps = 2000   -- 20%; allowed 0..5000
 where id = '<partner id>';
```

## Mark commissions paid (after the EFT)

```sql
-- everything owed to one partner up to the end of last month:
update public.referral_commissions
   set status = 'paid', paid_at = now()
 where partner_id = '<partner id>' and status = 'owed'
   and created_at < date_trunc('month', now());
```

## Monthly payout query

Run on the 1st; pay the totals, then mark paid as above. Amounts are ZAR cents.

```sql
select p.display_name, p.contact_email, p.code,
       count(*)                               as sales,
       sum(c.sale_cents)       / 100.0        as sales_rand,
       sum(c.commission_cents) / 100.0        as commission_owed_rand
  from public.referral_commissions c
  join public.referral_partners p on p.id = c.partner_id
 where c.status = 'owed'
   and c.created_at <  date_trunc('month', now())
 group by p.id, p.display_name, p.contact_email, p.code
 order by commission_owed_rand desc;
```

## Health checks

```sql
-- Paid referred events with NO commission row (partner not approved at the flip, a
-- manual unlock with no payments row, or a trigger failure; see error_logs source
-- 'referral-commission'). Fix by hand if the partner should have been paid.
select e.id, e.name, e.paid_at, p.display_name, p.status
  from public.events e
  join public.referral_partners p on p.id = e.referral_partner_id
 where e.is_paid is true
   and not exists (select 1 from public.referral_commissions c where c.event_id = e.id);
```

## Fraud and refund checks (do these before every payout)

The database cannot stop a partner booking through a second account of their own (only
the same account is blocked), and it does not reverse commission on refunds. Handle both
at payout time, because payouts are manual:

- **Hold period:** only pay commissions older than 30 days (`c.created_at < now() - interval '30 days'`),
  so refunds and chargebacks have cleared first.
- **Self-dealing:** before paying, look for referred events whose organizer email or domain
  matches the partner's `contact_email`, or a partner with many one-event organizers.
- **Refunded sale:** check the sale in Paystack; if it was refunded, do not pay that commission
  (delete or leave it `owed` and note it). A `void` status is a possible follow-up.
- **Names:** partners see the event names of their referred events. Keep the privacy policy and
  partner terms consistent with that.

## Known limits / follow-ups

- Refunds and chargebacks are not handled. To void a commission, delete or adjust its row by
  hand. A `void` status (widen the CHECK) plus a refund hook is a follow-up.
- Deleting a partner is blocked while they have commissions (payout records are kept);
  deleting their auth account only clears `referral_partners.user_id`.
