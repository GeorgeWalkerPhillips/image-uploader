-- ============================================================================
-- Photographer referral / commission program, database side (Nov 2026)
--
-- Business rules: percentage-of-sale commission (default 15% = 1500 bps, per
-- partner, 0..5000), manual EFT payouts (track owed vs paid only), NO client
-- discount (prices and amount checks are untouched), the owner approves every
-- partner by hand, free-tier events earn nothing.
--
-- Objects
--   TABLE referral_partners      one row per photographer (status pending/approved/suspended)
--   TABLE referral_commissions   one row per paid referred event (owed/paid), trigger-written
--   COLUMN events.referral_partner_id   nullable fk, write-once, never client-writable
--   TRIGGER trg_guard_event_referral    BEFORE INSERT/UPDATE on events (client write guard)
--   TRIGGER trg_record_referral_commission  AFTER UPDATE OF is_paid on events
--   RPC apply_referral_partner(text, text)
--   RPC my_referral_partner()
--   RPC my_referral_summary()
--   RPC attribute_event_referral(uuid, text)
--
-- enforce_event_billing_integrity() is deliberately NOT redefined: the client
-- guard for the new column is a separate trigger, so the billing function
-- (billing-trigger-preserve-on-update-2026-11.sql) keeps its exact behaviour.
--
-- HOW THE GUARD WORKS: the guard resets referral_partner_id on INSERT/UPDATE when
-- current_user is 'anon' or 'authenticated' (PostgREST switches to that role for
-- client calls). SECURITY DEFINER functions run as their owner, the service role
-- runs as service_role, and the SQL editor runs as postgres, so all of those may
-- write it. attribute_event_referral() is therefore the only client path.
--
-- COMMISSION TRIGGER ORDERING (verified by reading both unlock paths):
--   * applyPaystackPayment (webhook + verify) INSERTs the payments row BEFORE it
--     flips events.is_paid, so the trigger finds the payment.
--   * reconcile_paid_events() only acts on events that ALREADY have a succeeded
--     payments row, so the payment always exists before its flip.
--   If an event is ever flipped to paid by hand with no succeeded payments row,
--   no commission is written (and none can be inferred); see REFERRAL_PROGRAM.md
--   for the query that lists such events.
--   The trigger never raises: a failure is written to error_logs and swallowed, so
--   a commission problem can never block a customer's unlock.
--
-- Create-only and idempotent (if not exists / create or replace / drop trigger
-- if exists on OUR OWN triggers only). Needs payments, error_logs, events.
--
-- ROLLBACK (run only if no commissions need keeping; nothing else depends on these):
--   drop trigger if exists trg_record_referral_commission on public.events;
--   drop trigger if exists trg_guard_event_referral on public.events;
--   drop function if exists public.attribute_event_referral(uuid, text);
--   drop function if exists public.my_referral_summary();
--   drop function if exists public.my_referral_partner();
--   drop function if exists public.apply_referral_partner(text, text);
--   drop function if exists public.record_referral_commission();
--   drop function if exists public.guard_event_referral();
--   alter table public.events drop column if exists referral_partner_id;
--   drop table if exists public.referral_commissions;   -- DESTROYS payout records
--   drop table if exists public.referral_partners;
--
-- Verification script (rolled back by design): referral-partners.verify.sql
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.referral_partners (
  id             uuid primary key default gen_random_uuid(),
  -- set null (not cascade) on account deletion so payout records survive
  user_id        uuid unique references auth.users(id) on delete set null,
  display_name   text not null check (char_length(display_name) between 1 and 80),
  contact_email  text not null check (char_length(contact_email) between 3 and 254),
  code           text not null unique check (code ~ '^[A-Z0-9]{4,20}$'),
  status         text not null default 'pending' check (status in ('pending', 'approved', 'suspended')),
  commission_bps integer not null default 1500 check (commission_bps between 0 and 5000),
  created_at     timestamptz not null default now()
);

alter table public.events
  add column if not exists referral_partner_id uuid
  references public.referral_partners(id) on delete set null;

create index if not exists idx_events_referral_partner
  on public.events(referral_partner_id) where referral_partner_id is not null;

create table if not exists public.referral_commissions (
  id                uuid primary key default gen_random_uuid(),
  partner_id        uuid not null references public.referral_partners(id) on delete restrict,
  -- set null on event deletion; event_name is a snapshot so records stay readable
  event_id          uuid unique references public.events(id) on delete set null,
  event_name        text,
  payment_reference text not null unique,
  sale_cents        integer not null check (sale_cents > 0),
  commission_cents  integer not null check (commission_cents >= 0),
  status            text not null default 'owed' check (status in ('owed', 'paid')),
  paid_at           timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists idx_referral_commissions_partner
  on public.referral_commissions(partner_id, created_at desc);


-- ---------------------------------------------------------------------------
-- 2. RLS and grants. No client INSERT/UPDATE/DELETE on either table. Partners
--    read only their own rows; the commissions grant omits event_id and
--    payment_reference so even the own-row read exposes no event/payment link.
-- ---------------------------------------------------------------------------

alter table public.referral_partners    enable row level security;
alter table public.referral_commissions enable row level security;

revoke all on public.referral_partners    from public, anon, authenticated;
revoke all on public.referral_commissions from public, anon, authenticated;

grant select (id, user_id, display_name, contact_email, code, status, commission_bps, created_at)
  on public.referral_partners to authenticated;
grant select (id, partner_id, event_name, sale_cents, commission_cents, status, paid_at, created_at)
  on public.referral_commissions to authenticated;

drop policy if exists "Partners read own partner row" on public.referral_partners;
create policy "Partners read own partner row" on public.referral_partners
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Partners read own commissions" on public.referral_commissions;
create policy "Partners read own commissions" on public.referral_commissions
  for select to authenticated
  using (partner_id in (
    select rp.id from public.referral_partners rp where rp.user_id = (select auth.uid())
  ));


-- ---------------------------------------------------------------------------
-- 3. Client write guard for events.referral_partner_id
-- ---------------------------------------------------------------------------

create or replace function public.guard_event_referral()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- NOT security definer on purpose: current_user is the calling role.
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.referral_partner_id := null;
    else
      new.referral_partner_id := old.referral_partner_id;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_event_referral() from public, anon, authenticated;

drop trigger if exists trg_guard_event_referral on public.events;
create trigger trg_guard_event_referral
  before insert or update on public.events
  for each row execute function public.guard_event_referral();


-- ---------------------------------------------------------------------------
-- 4. Commission trigger (the only writer of referral_commissions)
-- ---------------------------------------------------------------------------

create or replace function public.record_referral_commission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner public.referral_partners;
  v_pay_ref text;
  v_sale    integer;
  v_comm    integer;
begin
  -- Fires only on the false/null -> true flip (see the trigger's WHEN clause).
  if new.referral_partner_id is null or new.tier = 'free' then
    return null;
  end if;

  begin
    -- Approved AT THIS MOMENT; a later approval never back-pays.
    select * into v_partner
      from public.referral_partners
     where id = new.referral_partner_id and status = 'approved';
    if not found then
      return null;
    end if;

    -- Sale amount comes from the recorded succeeded payment, not a tier price.
    select p.payment_reference, p.amount_cents
      into v_pay_ref, v_sale
      from public.payments p
     where p.event_id = new.id and p.status = 'succeeded' and p.currency = 'ZAR'
     order by p.created_at, p.payment_reference
     limit 1;
    if not found or v_sale is null or v_sale <= 0 then
      return null;
    end if;

    v_comm := floor(v_sale::numeric * v_partner.commission_bps / 10000)::integer;
    if v_comm <= 0 then
      return null;
    end if;

    insert into public.referral_commissions
      (partner_id, event_id, event_name, payment_reference, sale_cents, commission_cents)
    values
      (v_partner.id, new.id, new.name, v_pay_ref, v_sale, v_comm)
    on conflict do nothing;
  exception when others then
    -- Never block a customer's unlock over a commission problem.
    begin
      insert into public.error_logs (event_id, severity, source, message)
      values (new.id, 'error', 'referral-commission',
              'Failed to record referral commission (sqlstate ' || sqlstate || ')');
    exception when others then
      null;
    end;
  end;

  return null;
end;
$$;

revoke all on function public.record_referral_commission() from public, anon, authenticated;

drop trigger if exists trg_record_referral_commission on public.events;
create trigger trg_record_referral_commission
  after update of is_paid on public.events
  for each row
  when (new.is_paid is true and old.is_paid is not true)
  execute function public.record_referral_commission();


-- ---------------------------------------------------------------------------
-- 5. RPCs
-- ---------------------------------------------------------------------------

create or replace function public.apply_referral_partner(p_display_name text, p_contact_email text)
returns table (id uuid, display_name text, code text, status text, commission_bps integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_name   text := pg_catalog.btrim(coalesce(p_display_name, ''));
  v_email  text := pg_catalog.btrim(coalesce(p_contact_email, ''));
  v_prefix text;
  v_code   text;
  v_try    integer := 0;
begin
  if v_uid is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'not_allowed: sign in with a full account to apply';
  end if;

  -- Idempotent: an existing application is returned unchanged.
  if exists (select 1 from public.referral_partners rp where rp.user_id = v_uid) then
    return query
      select rp.id, rp.display_name, rp.code, rp.status, rp.commission_bps
        from public.referral_partners rp where rp.user_id = v_uid;
    return;
  end if;

  if char_length(v_name) not between 1 and 80 then
    raise exception 'invalid_display_name';
  end if;
  if char_length(v_email) not between 3 and 254 or v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'invalid_contact_email';
  end if;

  v_prefix := pg_catalog.left(pg_catalog.regexp_replace(pg_catalog.upper(v_name), '[^A-Z0-9]', '', 'g'), 6);
  if v_prefix = '' then
    v_prefix := 'REF';
  end if;

  loop
    v_try := v_try + 1;
    -- gen_random_uuid() is cryptographically random; 5 hex chars of suffix.
    v_code := v_prefix || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 5));
    begin
      insert into public.referral_partners (user_id, display_name, contact_email, code)
      values (v_uid, v_name, v_email, v_code)
      on conflict (user_id) do nothing;
      exit;
    exception when unique_violation then
      -- code collision: retry with a new suffix
      if v_try >= 10 then
        raise exception 'could_not_generate_code';
      end if;
    end;
  end loop;

  return query
    select rp.id, rp.display_name, rp.code, rp.status, rp.commission_bps
      from public.referral_partners rp where rp.user_id = v_uid;
end;
$$;

create or replace function public.my_referral_partner()
returns table (id uuid, display_name text, contact_email text, code text, status text,
               commission_bps integer, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  -- 0 or 1 rows (zero when the caller has not applied).
  select rp.id, rp.display_name, rp.contact_email, rp.code, rp.status, rp.commission_bps, rp.created_at
    from public.referral_partners rp
   where rp.user_id = auth.uid();
$$;

create or replace function public.my_referral_summary()
returns table (referred_events bigint, paid_events bigint,
               commission_owed_cents bigint, commission_paid_cents bigint,
               recent_commissions jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  -- Always one row (zeros for a caller who is not a partner). Event NAME only; no
  -- event id, guest data, organizer identity or payment reference leaves here.
  with me as (
    select rp.id from public.referral_partners rp where rp.user_id = auth.uid()
  )
  select
    (select count(*) from public.events e where e.referral_partner_id in (select id from me)),
    (select count(*) from public.events e
      where e.referral_partner_id in (select id from me) and e.is_paid is true),
    coalesce((select sum(c.commission_cents) from public.referral_commissions c
               where c.partner_id in (select id from me) and c.status = 'owed'), 0)::bigint,
    coalesce((select sum(c.commission_cents) from public.referral_commissions c
               where c.partner_id in (select id from me) and c.status = 'paid'), 0)::bigint,
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'event_name', r.event_name,
               'sale_cents', r.sale_cents,
               'commission_cents', r.commission_cents,
               'status', r.status,
               'created_at', r.created_at) order by r.created_at desc)
        from (
          select c.event_name, c.sale_cents, c.commission_cents, c.status, c.created_at
            from public.referral_commissions c
           where c.partner_id in (select id from me)
           order by c.created_at desc
           limit 20
        ) r
    ), '[]'::jsonb);
$$;

create or replace function public.attribute_event_referral(p_event_id uuid, p_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_code    text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_code, '')));
  v_event   public.events;
  v_partner public.referral_partners;
begin
  -- Every failure path returns false and says nothing about whether a code exists.
  if v_uid is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return false;
  end if;
  if v_code !~ '^[A-Z0-9]{4,20}$' then
    return false;
  end if;

  select * into v_event
    from public.events e
   where e.id = p_event_id and e.created_by = v_uid
   for update;
  if not found then
    return false;
  end if;

  if v_event.is_paid is true
     or v_event.payment_status = 'completed'
     or v_event.tier = 'free'
     or v_event.referral_partner_id is not null then
    return false;
  end if;

  select * into v_partner
    from public.referral_partners rp
   where rp.code = v_code and rp.status = 'approved';
  if not found or v_partner.user_id is not distinct from v_uid then
    return false;
  end if;

  -- Runs as the function owner, so the client write guard lets this through.
  update public.events set referral_partner_id = v_partner.id
   where id = v_event.id and referral_partner_id is null;
  return found;
exception when others then
  return false;
end;
$$;


-- ---------------------------------------------------------------------------
-- 6. Function grants. Supabase default privileges grant execute to anon and
--    authenticated on new functions, so revoke explicitly, then grant narrowly.
-- ---------------------------------------------------------------------------

revoke all on function public.apply_referral_partner(text, text) from public, anon, authenticated;
revoke all on function public.my_referral_partner()              from public, anon, authenticated;
revoke all on function public.my_referral_summary()              from public, anon, authenticated;
revoke all on function public.attribute_event_referral(uuid, text) from public, anon, authenticated;

grant execute on function public.apply_referral_partner(text, text) to authenticated;
grant execute on function public.my_referral_partner()              to authenticated;
grant execute on function public.my_referral_summary()              to authenticated;
grant execute on function public.attribute_event_referral(uuid, text) to authenticated;

notify pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- FOLLOW-UP (not built): refunds / chargebacks. A refunded sale should void its
-- commission. Needs a 'void' status (widen the CHECK) and a hook where refunds are
-- recorded; until then, handle manually: delete or adjust the row in the SQL editor.
--
-- VERIFY (read-only):
--   select tablename, rowsecurity from pg_tables
--    where tablename in ('referral_partners','referral_commissions');       -- both true
--   select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute')
--     from pg_proc p cross join pg_roles r
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('apply_referral_partner','my_referral_partner','my_referral_summary','attribute_event_referral')
--      and r.rolname in ('anon','authenticated');                            -- true only for authenticated
--   select proname, proconfig from pg_proc
--    where proname in ('apply_referral_partner','my_referral_partner','my_referral_summary',
--                      'attribute_event_referral','record_referral_commission')
--      and pronamespace = 'public'::regnamespace;                            -- search_path="" on all
-- ----------------------------------------------------------------------------
