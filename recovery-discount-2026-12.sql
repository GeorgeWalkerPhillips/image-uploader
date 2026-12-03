-- ============================================================================
-- One-time recovery discount for abandoned checkouts (Dec 2026)
--
-- WHY: organizers who create a paid-tier event and never pay are emailed by
-- nudge-unpaid-events. The SECOND nudge ("pre_event", event within 7 days)
-- now carries a one-time 10% discount valid for 7 days. One discount per event,
-- never for the free tier, never stackable. The client never decides the price:
-- paystack-initialize reserves the code server-side and computes the amount,
-- and paystack-webhook / paystack-verify / reconcile_paid_events() only accept a
-- discounted charge that matches that reservation exactly.
--
-- Contents (re-runnable; apply in order):
--   BATCH 1  public.event_discounts                       (service_role only)
--   BATCH 2  public.recovery_discounted_amount_cents()    pure price maths (SYNC POINT)
--   BATCH 3  create / get / reserve / redeem functions    (service_role only)
--   BATCH 4  reconcile_paid_events_preview() redefined    (so reconcile accepts a reserved discount)
--   BATCH 5  grants
--
-- Apply AFTER reconcile-paid-events-2026-11.sql and unpaid-event-nudges-2026-11.sql.
-- Deploy order: apply this SQL FIRST, then deploy paystack-initialize,
-- paystack-webhook, paystack-verify and nudge-unpaid-events. (The Edge Functions
-- only touch the new objects on the discount path / pre_event nudge, and degrade
-- safely when they are missing: nudge sends no offer, a code is refused.)
--
-- DEVIATIONS FROM THE BRIEF (deliberate):
--   * extra column reserved_at, so a charge reserved after expires_at is never accepted;
--   * extra function get_recovery_discount(): paystack-initialize needs the percent to
--     compute the amount BEFORE it can call reserve_recovery_discount(..., amount);
--   * reconcile_paid_events() itself is NOT re-created: its body is unchanged and it only
--     reads reconcile_paid_events_preview(), which IS replaced here. Its behaviour for
--     discounted payments follows from the preview.
--   * reconcile accepts a matching reservation even if redeemed_at is set (redeem happens
--     right after the unlock, so a later re-lock must still be fixable). The Edge Function
--     helper (recoveryDiscount.ts) requires non-redeemed for NEW charges.
--
-- SYNC POINTS: recovery_discounted_amount_cents() mirrors discountedAmountCents() in
-- supabase/functions/_shared/recoveryDiscount.ts; the tier prices in the preview below
-- (as before) mirror TIER_CONFIG (paystackPayment.ts), TIER_PRICES
-- (reconcilePaidEvents.ts), pricingTiers.js and the billing trigger.
--
-- ROLLBACK (no data outside this feature is touched; events already unlocked with a
-- discount stay unlocked):
--   1. re-create the previous reconcile_paid_events_preview() by re-running BATCH 1 of
--      reconcile-paid-events-2026-11.sql (create or replace; safe);
--   2. drop function public.redeem_recovery_discount(uuid, text);
--      drop function public.reserve_recovery_discount(uuid, text, text, integer);
--      drop function public.get_recovery_discount(uuid, text);
--      drop function public.create_recovery_discount(uuid);
--      drop function public.recovery_discounted_amount_cents(integer, integer);
--      drop table public.event_discounts;
--   Roll back the Edge Functions first (or at least before step 2) so nothing calls them.
-- ============================================================================

-- BATCH 1
create table if not exists public.event_discounts (
  event_id                uuid primary key references public.events(id) on delete cascade,
  code                    text not null unique,
  percent                 integer not null check (percent between 1 and 20),
  expires_at              timestamptz not null,
  reserved_reference      text,
  reserved_amount_cents   integer,
  reserved_at             timestamptz,
  redeemed_at             timestamptz,
  created_at              timestamptz not null default now()
);

alter table public.event_discounts enable row level security;
-- No policies: only service_role (which bypasses RLS) ever reads or writes this.
revoke all on public.event_discounts from anon, authenticated;

-- BATCH 2
-- Whole-rand price after a percentage discount: rounded half up to the nearest
-- rand, never below R1, never above the base price. Integer maths only.
create or replace function public.recovery_discounted_amount_cents(p_base_cents integer, p_percent integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select greatest(least(p_base_cents, 100),
                  least(p_base_cents, (((p_base_cents::bigint * (100 - p_percent) + 5000) / 10000) * 100)::integer));
$$;

-- BATCH 3
-- (a) Idempotent. Returns the event's existing unexpired, unredeemed discount, or
-- creates it. Refuses free/unknown tiers and paid events. If a discount was ever
-- issued and has expired or been redeemed it returns NO ROWS (never a second one).
create or replace function public.create_recovery_discount(p_event_id uuid)
returns table (code text, percent integer, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event record;
begin
  select e.id, e.tier, e.is_paid, e.payment_status
    into v_event
    from public.events e
   where e.id = p_event_id;

  if not found then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if v_event.tier not in ('starter', 'growth', 'unlimited') then
    raise exception 'event tier is not eligible for a discount' using errcode = '22023';
  end if;
  if v_event.is_paid is true or v_event.payment_status is not distinct from 'completed' then
    raise exception 'event is already paid' using errcode = '22023';
  end if;

  insert into public.event_discounts as d (event_id, code, percent, expires_at)
  values (
    p_event_id,
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
      || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    10,
    pg_catalog.now() + interval '7 days'
  )
  on conflict (event_id) do nothing;

  return query
    select d.code, d.percent, d.expires_at
      from public.event_discounts d
     where d.event_id = p_event_id
       and d.redeemed_at is null
       and d.expires_at > pg_catalog.now();
end;
$$;

-- Read-only validity check used by paystack-initialize to learn the percent.
create or replace function public.get_recovery_discount(p_event_id uuid, p_code text)
returns table (percent integer, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select d.percent, d.expires_at
    from public.event_discounts d
    join public.events e on e.id = d.event_id
   where d.event_id = p_event_id
     and d.code = p_code
     and d.redeemed_at is null
     and d.expires_at > pg_catalog.now()
     and e.is_paid is not true
     and e.payment_status is distinct from 'completed'
     and e.tier in ('starter', 'growth', 'unlimited');
$$;

-- (b) Records the reservation (this reference, this amount) if the code matches the
-- event, is unexpired and unredeemed. Returns the percent, or NO ROWS if invalid.
-- A later checkout for the same event replaces an earlier unredeemed reservation.
create or replace function public.reserve_recovery_discount(
  p_event_id     uuid,
  p_code         text,
  p_reference    text,
  p_amount_cents integer
)
returns table (percent integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_reference is null or pg_catalog.length(p_reference) = 0 or p_amount_cents is null or p_amount_cents < 100 then
    raise exception 'invalid reservation' using errcode = '22023';
  end if;

  return query
    update public.event_discounts d
       set reserved_reference    = p_reference,
           reserved_amount_cents = p_amount_cents,
           reserved_at           = pg_catalog.now()
      from public.events e
     where d.event_id = p_event_id
       and e.id = d.event_id
       and d.code = p_code
       and d.redeemed_at is null
       and d.expires_at > pg_catalog.now()
       and e.is_paid is not true
       and e.payment_status is distinct from 'completed'
       and e.tier in ('starter', 'growth', 'unlimited')
    returning d.percent;
end;
$$;

-- (c) Marks the discount used, only for the reserved reference. Returns true if
-- this call redeemed it (false when already redeemed or the reference differs).
create or replace function public.redeem_recovery_discount(p_event_id uuid, p_reference text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.event_discounts
     set redeemed_at = pg_catalog.now()
   where event_id = p_event_id
     and reserved_reference = p_reference
     and redeemed_at is null;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- BATCH 4
-- Same as reconcile-paid-events-2026-11.sql BATCH 1 except: the amount check also
-- accepts a payment whose reference and amount match this event's reserved
-- discount (and equal the discounted price). Everything else is identical.
create or replace function public.reconcile_paid_events_preview()
returns table (
  event_id             uuid,
  tier                 text,
  payment_reference    text,
  payment_amount_cents integer,
  payment_currency     text,
  paid_recorded_at     timestamptz,
  verdict              text,
  reason               text,
  guest_cap            integer,
  photo_cap_per_guest  integer
)
language sql
stable
security definer
set search_path = ''
as $$
  -- SYNC POINT with TIER_CONFIG (paystackPayment.ts), pricingTiers.js and the billing trigger.
  with tiers (tier, price_cents, guest_cap, photo_cap) as (
    values
      ('starter'::text,   17900, 25,  15),
      ('growth'::text,    39900, 50,  25),
      ('unlimited'::text, 99900, 500, 50)
  ),
  candidates as (
    select
      e.id                as event_id,
      e.tier              as tier,
      p.payment_reference as payment_reference,
      p.amount_cents      as payment_amount_cents,
      p.currency          as payment_currency,
      p.created_at        as paid_recorded_at,
      case
        when t.tier is null then
          'tier is not a paid tier'
        when p.currency is distinct from 'ZAR' then
          'payment currency is not ZAR'
        when p.amount_cents is distinct from t.price_cents
             and not (
               d.event_id is not null
               and d.reserved_reference = p.payment_reference
               and d.reserved_amount_cents = p.amount_cents
               and p.amount_cents = public.recovery_discounted_amount_cents(t.price_cents, d.percent)
             ) then
          'payment amount does not match the tier price'
        when p.user_id is distinct from e.created_by then
          'payment owner differs from event owner'
        else null
      end                 as reason,
      t.guest_cap         as guest_cap,
      t.photo_cap         as photo_cap_per_guest
    from public.payments p
    join public.events e on e.id = p.event_id
    left join tiers t on t.tier = e.tier
    left join public.event_discounts d on d.event_id = e.id
    where p.status = 'succeeded'
      and p.created_at >= now() - interval '14 days'
      and p.created_at <  now() - interval '2 minutes'
      and (e.is_paid is not true or e.payment_status is distinct from 'completed')
  )
  select distinct on (c.event_id)
    c.event_id,
    c.tier,
    c.payment_reference,
    c.payment_amount_cents,
    c.payment_currency,
    c.paid_recorded_at,
    case when c.reason is null then 'fixable' else 'needs_manual_review' end as verdict,
    c.reason,
    c.guest_cap,
    c.photo_cap_per_guest
  from candidates c
  order by c.event_id, (c.reason is not null), c.paid_recorded_at, c.payment_reference;
$$;

-- BATCH 5 (Supabase grants execute on new public functions to anon/authenticated by default)
revoke all on function public.recovery_discounted_amount_cents(integer, integer) from public, anon, authenticated;
revoke all on function public.create_recovery_discount(uuid)                     from public, anon, authenticated;
revoke all on function public.get_recovery_discount(uuid, text)                  from public, anon, authenticated;
revoke all on function public.reserve_recovery_discount(uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.redeem_recovery_discount(uuid, text)               from public, anon, authenticated;
revoke all on function public.reconcile_paid_events_preview()                    from public, anon, authenticated;
grant execute on function public.recovery_discounted_amount_cents(integer, integer) to service_role;
grant execute on function public.create_recovery_discount(uuid)                     to service_role;
grant execute on function public.get_recovery_discount(uuid, text)                  to service_role;
grant execute on function public.reserve_recovery_discount(uuid, text, text, integer) to service_role;
grant execute on function public.redeem_recovery_discount(uuid, text)               to service_role;
grant execute on function public.reconcile_paid_events_preview()                    to service_role;

notify pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- VERIFY (read-only):
--   select has_table_privilege('anon', 'public.event_discounts', 'select'),
--          has_table_privilege('authenticated', 'public.event_discounts', 'select');  -- false, false
--   select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute')
--     from pg_proc p cross join pg_roles r
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('create_recovery_discount','get_recovery_discount','reserve_recovery_discount',
--                        'redeem_recovery_discount','recovery_discounted_amount_cents','reconcile_paid_events_preview')
--      and r.rolname in ('anon','authenticated','service_role');                      -- true ONLY for service_role
--   select public.recovery_discounted_amount_cents(17900, 10),   -- 16100
--          public.recovery_discounted_amount_cents(39900, 10),   -- 35900
--          public.recovery_discounted_amount_cents(99900, 10);   -- 89900
--   select * from public.reconcile_paid_events_preview();                              -- zero rows when healthy
-- ----------------------------------------------------------------------------
