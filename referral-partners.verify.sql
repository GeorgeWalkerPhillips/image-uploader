-- ============================================================================
-- Scripted verification for referral-partners-2026-11.sql
--
-- Run as ONE statement in the SQL editor (as postgres), AFTER the migration.
-- It creates throwaway partners, events and payments, exercises the RPCs and the
-- commission trigger, then ALWAYS ends with `raise exception`, so nothing is
-- persisted. The error text is the result:
--     VERIFY PASS: ...   everything behaved
--     VERIFY FAIL: ...   lists each failed assertion
--
-- Needs at least one row in auth.users. Run when no real payment is mid-flight
-- (nothing survives the rollback regardless).
-- ============================================================================

do $$
declare
  v_fail     text := '';
  v_user     uuid;
  v_tag      text := pg_catalog.substr(pg_catalog.md5(pg_catalog.random()::text), 1, 8);
  v_svc      text := '{"role":"service_role"}';
  v_claims   text;
  v_anon     text;
  v_partner  uuid;   -- approved partner A (no user)
  v_pend     uuid;   -- pending partner (no user)
  v_self     uuid;   -- the owner's own partner row, approved
  v_code_a   text;
  v_code_p   text;
  v_code_s   text;
  v_ev_ok    uuid;   -- growth, referred to A, paid via webhook-style order
  v_ev_pend  uuid;   -- growth, referred to pending partner
  v_ev_free  uuid;   -- free tier referred to A
  v_ev_rec   uuid;   -- growth, referred to A, unlocked by reconcile_paid_events()
  v_ev_self  uuid;   -- growth, owner tries to refer to self
  v_ev_guard uuid;   -- growth, client tries to write referral column
  v_ev_paid  uuid;   -- already paid
  v_ev_other uuid;   -- growth, second event to test write-once
  v_ok       boolean;
  v_n        integer;
  v_row      record;
  v_ref      uuid;
  v_name     text;
begin
  select id into v_user from auth.users order by created_at limit 1;
  if v_user is null then
    raise exception 'VERIFY FAIL: no row in auth.users to use as event owner';
  end if;

  v_claims := '{"role":"authenticated","sub":"' || v_user || '"}';
  v_anon   := '{"role":"authenticated","is_anonymous":true,"sub":"' || v_user || '"}';

  -- ---- setup as service role (billing trigger lets us write billing fields)
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true);

  insert into public.referral_partners (display_name, contact_email, code, status)
  values ('Verify A ' || v_tag, 'a@example.invalid', 'VA' || upper(v_tag), 'approved')
  returning id, code into v_partner, v_code_a;
  insert into public.referral_partners (display_name, contact_email, code, status)
  values ('Verify P ' || v_tag, 'p@example.invalid', 'VP' || upper(v_tag), 'pending')
  returning id, code into v_pend, v_code_p;

  insert into public.events (name, start_date, end_date, expiry_date, created_by, tier,
                             is_paid, payment_status, guest_cap, photo_cap_per_guest)
  values
    ('verify-ok-'    || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', false, 'pending_payment', 50, 25),
    ('verify-pend-'  || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', false, 'pending_payment', 50, 25),
    ('verify-free-'  || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'free',   false, 'free',            5, 5),
    ('verify-rec-'   || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', false, 'pending_payment', 50, 25),
    ('verify-self-'  || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', false, 'pending_payment', 50, 25),
    ('verify-guard-' || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', false, 'pending_payment', 50, 25),
    ('verify-paid-'  || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', true,  'completed',       50, 25),
    ('verify-other-' || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_user, 'growth', false, 'pending_payment', 50, 25);

  select id into v_ev_ok    from public.events where name = 'verify-ok-'    || v_tag;
  select id into v_ev_pend  from public.events where name = 'verify-pend-'  || v_tag;
  select id into v_ev_free  from public.events where name = 'verify-free-'  || v_tag;
  select id into v_ev_rec   from public.events where name = 'verify-rec-'   || v_tag;
  select id into v_ev_self  from public.events where name = 'verify-self-'  || v_tag;
  select id into v_ev_guard from public.events where name = 'verify-guard-' || v_tag;
  select id into v_ev_paid  from public.events where name = 'verify-paid-'  || v_tag;
  select id into v_ev_other from public.events where name = 'verify-other-' || v_tag;

  -- ---- (1) anonymous cannot apply -------------------------------------------
  perform set_config('request.jwt.claims', v_anon, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  begin
    perform * from public.apply_referral_partner('Anon', 'anon@example.invalid');
    v_fail := v_fail || 'anonymous: apply_referral_partner did not raise; ';
  exception when others then
    if sqlerrm not like 'not_allowed%' then
      v_fail := v_fail || 'anonymous: unexpected error ' || sqlerrm || '; ';
    end if;
  end;
  if public.attribute_event_referral(v_ev_ok, v_code_a) is not false then
    v_fail := v_fail || 'anonymous: attribute_event_referral did not return false; ';
  end if;
  if exists (select 1 from public.referral_partners where user_id = v_user) then
    v_fail := v_fail || 'anonymous: a partner row was created; ';
  end if;

  -- ---- (2) real user applies: pending, idempotent, code shape ----------------
  perform set_config('request.jwt.claims', v_claims, true);
  select * into v_row from public.apply_referral_partner('Self Photog ' || v_tag, 'self@example.invalid');
  v_self := v_row.id; v_code_s := v_row.code;
  if v_row.status <> 'pending' or v_row.commission_bps <> 1500 or v_row.code !~ '^[A-Z0-9]{4,20}$' then
    v_fail := v_fail || 'apply: row not pending / 1500 bps / valid code (' || v_row.status || '); ';
  end if;
  select count(*) into v_n from public.apply_referral_partner('Other name', 'other@example.invalid');
  if v_n <> 1 or (select id from public.apply_referral_partner('x', 'x@example.invalid')) is distinct from v_self then
    v_fail := v_fail || 'apply: not idempotent; ';
  end if;
  select count(*) into v_n from public.referral_partners where user_id = v_user;
  if v_n <> 1 then
    v_fail := v_fail || 'apply: ' || v_n || ' rows for one user; ';
  end if;
  if (select count(*) from public.my_referral_partner()) <> 1 then
    v_fail := v_fail || 'my_referral_partner: expected 1 row; ';
  end if;

  -- Pending code cannot be used; then approve the owner's own partner row.
  if public.attribute_event_referral(v_ev_ok, v_code_s) is not false then
    v_fail := v_fail || 'attribution: pending self-partner code accepted; ';
  end if;
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  update public.referral_partners set status = 'approved' where id = v_self;
  perform set_config('request.jwt.claims', v_claims, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  -- ---- (3) attribution rules ---------------------------------------------------
  if public.attribute_event_referral(v_ev_self, v_code_s) is not false then
    v_fail := v_fail || 'self-referral: owner referred own event to own approved code; ';
  end if;
  if public.attribute_event_referral(v_ev_ok, 'NOSUCHCODE9') is not false then
    v_fail := v_fail || 'attribution: unknown code returned true; ';
  end if;
  if public.attribute_event_referral(v_ev_ok, v_code_p) is not false then
    v_fail := v_fail || 'attribution: pending partner code accepted; ';
  end if;
  if public.attribute_event_referral(v_ev_paid, v_code_a) is not false then
    v_fail := v_fail || 'attribution: already-paid event accepted; ';
  end if;
  if public.attribute_event_referral(v_ev_free, v_code_a) is not false then
    v_fail := v_fail || 'attribution: free-tier event accepted; ';
  end if;
  if public.attribute_event_referral(v_ev_ok, lower(v_code_a)) is not true then
    v_fail := v_fail || 'attribution: valid (lower-case) code rejected; ';
  end if;
  -- write-once: a different code, then the same code, both refused
  if public.attribute_event_referral(v_ev_ok, v_code_s) is not false
     or public.attribute_event_referral(v_ev_ok, v_code_a) is not false then
    v_fail := v_fail || 'write-once: second attribution accepted; ';
  end if;
  select referral_partner_id into v_ref from public.events where id = v_ev_ok;
  if v_ref is distinct from v_partner then
    v_fail := v_fail || 'write-once: referral changed or missing; ';
  end if;
  -- a different user (not the owner) cannot attribute
  perform set_config('request.jwt.claims',
                     '{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000dead"}', true);
  if public.attribute_event_referral(v_ev_other, v_code_a) is not false then
    v_fail := v_fail || 'attribution: non-owner accepted; ';
  end if;
  perform set_config('request.jwt.claims', v_claims, true);
  -- the pending partner and the other events for the commission tests
  if public.attribute_event_referral(v_ev_rec, v_code_a) is not true then
    v_fail := v_fail || 'attribution: ev_rec setup failed; ';
  end if;

  -- ---- (4) client cannot write the column or the tables directly -----------------
  perform set_config('request.jwt.claims', v_claims, true);
  execute 'set local role authenticated';
  begin
    update public.events set name = name || '-g', referral_partner_id = v_pend where id = v_ev_guard;
  exception when others then
    v_fail := v_fail || 'guard: client update errored (' || sqlerrm || '); ';
  end;
  begin
    update public.events set referral_partner_id = v_pend where id = v_ev_ok;  -- re-point attempt
  exception when others then
    v_fail := v_fail || 'guard: client re-point errored (' || sqlerrm || '); ';
  end;
  begin
    insert into public.referral_partners (display_name, contact_email, code, status)
    values ('Evil', 'e@example.invalid', 'EVIL1234', 'approved');
    v_fail := v_fail || 'rls: client INSERT on referral_partners succeeded; ';
  exception when insufficient_privilege then null;
  when others then
    v_fail := v_fail || 'rls: client INSERT raised unexpected ' || sqlstate || '; ';
  end;
  begin
    update public.referral_partners set status = 'approved' where id = v_pend;
    v_fail := v_fail || 'rls: client UPDATE on referral_partners succeeded; ';
  exception when insufficient_privilege then null;
  when others then
    v_fail := v_fail || 'rls: client UPDATE raised unexpected ' || sqlstate || '; ';
  end;
  begin
    perform 1 from public.referral_commissions;
  exception when others then
    v_fail := v_fail || 'rls: client SELECT on referral_commissions errored; ';
  end;
  -- the client sees only its own partner row (not A or pending)
  select count(*) into v_n from public.referral_partners;
  if v_n <> 1 then
    v_fail := v_fail || 'rls: client sees ' || v_n || ' partner rows (expected 1); ';
  end if;
  execute 'reset role';
  select name into v_name from public.events where id = v_ev_guard;
  select referral_partner_id into v_ref from public.events where id = v_ev_guard;
  if v_ref is not null then
    v_fail := v_fail || 'guard: client wrote referral_partner_id on UPDATE; ';
  end if;
  if v_name is distinct from 'verify-guard-' || v_tag || '-g' then
    v_fail := v_fail || 'guard: the client update did not apply (test inconclusive); ';
  end if;
  select referral_partner_id into v_ref from public.events where id = v_ev_ok;
  if v_ref is distinct from v_partner then
    v_fail := v_fail || 'guard: client re-pointed an attributed event; ';
  end if;

  -- ---- (5) commissions -------------------------------------------------------------
  -- Referral set directly (service) for the pending-partner and free-tier cases.
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  update public.events set referral_partner_id = v_pend    where id = v_ev_pend;
  update public.events set referral_partner_id = v_partner where id = v_ev_free;

  -- Payments first, THEN the flip: the same order as applyPaystackPayment.
  insert into public.payments (event_id, user_id, payment_reference, amount_cents, currency, status, metadata)
  values
    (v_ev_ok,   v_user, 'verify-' || v_tag || '-ok',   39900, 'ZAR', 'succeeded', '{"tier":"growth"}'),
    (v_ev_pend, v_user, 'verify-' || v_tag || '-pend', 39900, 'ZAR', 'succeeded', '{"tier":"growth"}'),
    (v_ev_free, v_user, 'verify-' || v_tag || '-free', 17900, 'ZAR', 'succeeded', '{"tier":"free"}'),
    (v_ev_rec,  v_user, 'verify-' || v_tag || '-rec',  39900, 'ZAR', 'succeeded', '{"tier":"growth"}');

  update public.events set is_paid = true, payment_status = 'completed', paid_at = now()
   where id in (v_ev_ok, v_ev_pend, v_ev_free);

  select * into v_row from public.referral_commissions where event_id = v_ev_ok;
  if not found then
    v_fail := v_fail || 'commission: none created on flip; ';
  elsif v_row.sale_cents <> 39900 or v_row.commission_cents <> 5985 or v_row.status <> 'owed'
        or v_row.partner_id <> v_partner or v_row.payment_reference <> 'verify-' || v_tag || '-ok' then
    v_fail := v_fail || 'commission: wrong values (' || v_row.sale_cents || '/' || v_row.commission_cents || '/' || v_row.status || '); ';
  end if;

  -- exactly once: re-flip false -> true and touch again
  update public.events set is_paid = false where id = v_ev_ok;
  update public.events set is_paid = true  where id = v_ev_ok;
  update public.events set paid_at = now() where id = v_ev_ok;
  select count(*) into v_n from public.referral_commissions where event_id = v_ev_ok;
  if v_n <> 1 then
    v_fail := v_fail || 'commission: ' || v_n || ' rows after re-flip (expected exactly 1); ';
  end if;

  select count(*) into v_n from public.referral_commissions where event_id = v_ev_pend;
  if v_n <> 0 then
    v_fail := v_fail || 'commission: created for an unapproved partner; ';
  end if;
  select count(*) into v_n from public.referral_commissions where event_id = v_ev_free;
  if v_n <> 0 then
    v_fail := v_fail || 'commission: created for a free-tier event; ';
  end if;

  -- reconcile path: the payment predates the flip by >2 min, event still locked
  update public.payments set created_at = now() - interval '10 minutes'
   where payment_reference = 'verify-' || v_tag || '-rec';
  perform * from public.reconcile_paid_events();
  if not exists (select 1 from public.events where id = v_ev_rec and is_paid is true) then
    v_fail := v_fail || 'reconcile: test event was not unlocked (test inconclusive); ';
  end if;
  select count(*) into v_n from public.referral_commissions where event_id = v_ev_rec;
  if v_n <> 1 then
    v_fail := v_fail || 'reconcile: ' || v_n || ' commission rows after reconcile (expected 1); ';
  end if;

  -- Only the partner's status AT the moment of a false -> true flip matters: the
  -- pending partner earned nothing above; once approved, a genuine new flip would
  -- record (this is why approval should happen before the event is paid).
  update public.referral_partners set status = 'approved' where id = v_pend;
  update public.events set is_paid = false where id = v_ev_pend;
  update public.events set is_paid = true  where id = v_ev_pend;
  select count(*) into v_n from public.referral_commissions where event_id = v_ev_pend;
  if v_n <> 1 then
    v_fail := v_fail || 'commission: re-flip after approval should now record (got ' || v_n || '); ';
  end if;
  -- (the above documents behaviour: only the flip moment matters)

  -- ---- (6) summary exposes only the safe shape ----------------------------------------
  -- Own summary (self partner) is empty; A's data must not leak to this caller.
  perform set_config('request.jwt.claims', v_claims, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select * into v_row from public.my_referral_summary();
  if v_row.commission_owed_cents <> 0 or v_row.referred_events <> 0
     or jsonb_array_length(v_row.recent_commissions) <> 0 then
    v_fail := v_fail || 'summary: caller sees another partner''s data; ';
  end if;

  if v_fail <> '' then
    raise exception 'VERIFY FAIL: %', v_fail;
  end if;
  raise exception 'VERIFY PASS: anonymous blocked, self-referral blocked, write-once attribution, client column/table writes blocked, commission exactly once (5985 on 39900 at 15%%), none for pending partner or free tier, reconcile path ok (rolled back by design)';
end
$$;
