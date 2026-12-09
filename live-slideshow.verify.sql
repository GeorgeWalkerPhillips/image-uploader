-- ============================================================================
-- Scripted verification for live-slideshow-2026-12.sql
--
-- Run as ONE statement in the SQL editor (as postgres), AFTER the migration.
-- Creates throwaway events/photos, exercises the RPCs, grants, triggers and RLS as
-- the real API roles (SET LOCAL ROLE anon / authenticated), then ALWAYS ends with
-- `raise exception`, so nothing is persisted. The error text is the result:
--     VERIFY PASS: ...   everything behaved
--     VERIFY FAIL: ...   lists each failed assertion
--
-- Needs at least TWO rows in auth.users (owner and a different "guest" user).
-- Run when no real payment is mid-flight (nothing survives the rollback regardless).
-- ============================================================================

do $$
declare
  v_fail   text := '';
  v_owner  uuid;
  v_guest  uuid;
  v_tag    text := pg_catalog.substr(pg_catalog.md5(pg_catalog.random()::text), 1, 8);
  v_svc    text := '{"role":"service_role"}';
  v_ev     uuid;   -- paid unlimited
  v_ev_gr  uuid;   -- paid growth
  v_ev_unp uuid;   -- unpaid unlimited
  v_ev_free uuid;  -- free
  v_tok    text;
  v_tok2   text;
  v_p1     uuid;
  v_p2     uuid;
  v_p3     uuid;
  v_r      text;
  v_n      bigint;
  v_t0     timestamptz;
  v_t1     timestamptz;
  v_bad    text := pg_catalog.repeat('0', 64);
  v_claims_owner text;
  v_claims_anonauth text;
  v_claims_guest text;
begin
  select id into v_owner from auth.users order by created_at limit 1;
  select id into v_guest from auth.users where id <> v_owner order by created_at limit 1;
  if v_owner is null or v_guest is null then
    raise exception 'VERIFY FAIL: need two rows in auth.users';
  end if;
  v_claims_owner    := '{"role":"authenticated","sub":"' || v_owner || '"}';
  v_claims_anonauth := '{"role":"authenticated","is_anonymous":true,"sub":"' || v_owner || '"}';
  v_claims_guest    := '{"role":"authenticated","sub":"' || v_guest || '"}';

  -- Helper: run one statement as an API role. Returns 'ok:<rows>' (or 'ok:<value>' when
  -- p_capture), or the SQLSTATE of the error. Role changes are always undone.
  execute $f$
    create function pg_temp.try_as(p_role text, p_claims text, p_sql text, p_capture boolean default false)
    returns text language plpgsql as $b$
    declare v_n integer; v_out text;
    begin
      perform set_config('request.jwt.claims', p_claims, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_claims::jsonb ->> 'sub', ''), true);
      perform set_config('request.jwt.claim.role', p_role, true);
      execute 'set local role ' || p_role;
      begin
        if p_capture then
          execute p_sql into v_out;
          reset role;
          return 'ok:' || coalesce(v_out, 'null');
        end if;
        execute p_sql;
        get diagnostics v_n = row_count;
        reset role;
        return 'ok:' || v_n;
      exception when others then
        reset role;
        return sqlstate;
      end;
    end $b$;
  $f$;

  -- ---- setup as service role
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true); -- auth.role() reads this first; try_as() leaves it stale
  perform set_config('request.jwt.claim.role', 'service_role', true);

  insert into public.events (name, start_date, end_date, expiry_date, created_by, tier,
                             is_paid, payment_status, guest_cap, photo_cap_per_guest)
  values
    ('vs-unl-'  || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_owner, 'unlimited', true,  'completed',       500, 50),
    ('vs-grow-' || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_owner, 'growth',    true,  'completed',       50,  25),
    ('vs-unp-'  || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_owner, 'unlimited', false, 'pending_payment', 500, 50),
    ('vs-free-' || v_tag, now(), now() + interval '1 day', now() + interval '30 days', v_owner, 'free',      false, 'free',            5,   5);
  select id into v_ev      from public.events where name = 'vs-unl-'  || v_tag;
  select id into v_ev_gr   from public.events where name = 'vs-grow-' || v_tag;
  select id into v_ev_unp  from public.events where name = 'vs-unp-'  || v_tag;
  select id into v_ev_free from public.events where name = 'vs-free-' || v_tag;

  -- ---- (1) event_slideshows: RLS on, no policies, no client privileges
  select count(*) into v_n from pg_policies where schemaname = 'public' and tablename = 'event_slideshows';
  if v_n <> 0 then v_fail := v_fail || 'event_slideshows has policies; '; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.event_slideshows'::regclass) then
    v_fail := v_fail || 'event_slideshows RLS is off; ';
  end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', 'select count(*) from public.event_slideshows');
  if v_r <> '42501' then v_fail := v_fail || 'anon select event_slideshows -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, 'select count(*) from public.event_slideshows');
  if v_r <> '42501' then v_fail := v_fail || 'authenticated select event_slideshows -> ' || v_r || '; '; end if;

  -- ---- (2) anon cannot call the owner RPCs; internals are not callable by anyone
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select public.enable_slideshow(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'anon enable_slideshow -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select * from public.get_slideshow_settings(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'anon get_slideshow_settings -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select public.update_slideshow_settings(%L, true, 5, true)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'anon update_slideshow_settings -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select public.disable_slideshow(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'anon disable_slideshow -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select * from public._slideshow_valid(%L)', v_bad));
  if v_r <> '42501' then v_fail := v_fail || 'anon _slideshow_valid -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select * from public._slideshow_valid(%L)', v_bad));
  if v_r <> '42501' then v_fail := v_fail || 'authenticated _slideshow_valid -> ' || v_r || '; '; end if;

  -- exact EXECUTE grants (the calls above would also fail inside the function, so check the ACLs too)
  for v_r in
    select r.rolname || ' ' || p.proname
      from pg_proc p cross join pg_roles r
     where p.pronamespace = 'public'::regnamespace
       and r.rolname in ('anon', 'authenticated')
       and p.proname in ('enable_slideshow', 'get_slideshow_settings', 'update_slideshow_settings', 'disable_slideshow',
                         'slideshow_info', 'slideshow_feed', 'slideshow_ids', '_slideshow_valid', '_slideshow_require_owner')
       and has_function_privilege(r.rolname, p.oid, 'execute')
       and (r.rolname || ' ' || p.proname) not in (
         'authenticated enable_slideshow', 'authenticated get_slideshow_settings',
         'authenticated update_slideshow_settings', 'authenticated disable_slideshow',
         'anon slideshow_info', 'anon slideshow_feed', 'anon slideshow_ids',
         'authenticated slideshow_info', 'authenticated slideshow_feed', 'authenticated slideshow_ids')
  loop
    v_fail := v_fail || 'unexpected EXECUTE grant: ' || v_r || '; ';
  end loop;
  select count(*) into v_n
    from pg_proc p cross join pg_roles r
   where p.pronamespace = 'public'::regnamespace
     and has_function_privilege(r.rolname, p.oid, 'execute')
     and (r.rolname || ' ' || p.proname) in (
         'authenticated enable_slideshow', 'authenticated get_slideshow_settings',
         'authenticated update_slideshow_settings', 'authenticated disable_slideshow',
         'anon slideshow_info', 'anon slideshow_feed', 'anon slideshow_ids',
         'authenticated slideshow_info', 'authenticated slideshow_feed', 'authenticated slideshow_ids');
  if v_n <> 10 then v_fail := v_fail || 'expected 10 EXECUTE grants, found ' || v_n || '; '; end if;

  -- ---- (3) enable_slideshow rejections
  v_r := pg_temp.try_as('authenticated', v_claims_guest,    format('select public.enable_slideshow(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'non-owner enable -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_anonauth, format('select public.enable_slideshow(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'anonymous-auth enable -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select public.enable_slideshow(%L)', gen_random_uuid()));
  if v_r <> '42501' then v_fail := v_fail || 'unknown event enable -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select public.enable_slideshow(%L)', v_ev_unp));
  if v_r <> '22023' then v_fail := v_fail || 'unpaid enable -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select public.enable_slideshow(%L)', v_ev_gr));
  if v_r <> '22023' then v_fail := v_fail || 'growth enable -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select public.enable_slideshow(%L)', v_ev_free));
  if v_r <> '22023' then v_fail := v_fail || 'free enable -> ' || v_r || '; '; end if;
  select count(*) into v_n from public.event_slideshows where event_id in (v_ev_unp, v_ev_gr, v_ev_free);
  if v_n <> 0 then v_fail := v_fail || 'a rejected enable left a row; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_guest, format('select * from public.get_slideshow_settings(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'non-owner get settings -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_guest, format('select public.update_slideshow_settings(%L, true, 5, true)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'non-owner update settings -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_guest, format('select public.disable_slideshow(%L)', v_ev));
  if v_r <> '42501' then v_fail := v_fail || 'non-owner disable -> ' || v_r || '; '; end if;

  -- ---- (4) owner enables; settings round-trip
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select public.enable_slideshow(%L)', v_ev), true);
  v_tok := substr(v_r, 4);
  if v_r not like 'ok:%' or v_tok !~ '^[0-9a-f]{64}$' then
    v_fail := v_fail || 'owner enable did not return a 64-hex token (' || substr(v_r, 1, 8) || '); ';
  end if;
  perform set_config('request.jwt.claims', v_claims_owner, true);
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  select count(*) into v_n from public.get_slideshow_settings(v_ev) s
    where s.enabled and s.token = v_tok and not s.hold_new and s.seconds_per_photo = 8 and s.show_qr;
  if v_n <> 1 then v_fail := v_fail || 'get_slideshow_settings defaults wrong; '; end if;
  perform public.update_slideshow_settings(v_ev, null, 12, false);
  select count(*) into v_n from public.get_slideshow_settings(v_ev) s
    where s.enabled and s.token = v_tok and not s.hold_new and s.seconds_per_photo = 12 and not s.show_qr;
  if v_n <> 1 then v_fail := v_fail || 'update_slideshow_settings (NULL = unchanged) wrong; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner, format('select public.update_slideshow_settings(%L, null, 7, null)', v_ev));
  if v_r not in ('22023') then v_fail := v_fail || 'seconds_per_photo=7 not rejected -> ' || v_r || '; '; end if;
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true); -- auth.role() reads this first; try_as() leaves it stale
  perform set_config('request.jwt.claim.sub', '', true);

  -- ---- (5) photos: insert trigger, display_path CHECK
  insert into public.photos (event_id, uploaded_by, storage_path, file_name, file_size, mime_type)
  values (v_ev, v_guest, v_ev || '/a-' || v_tag || '.jpg', 'a.jpg', 1, 'image/jpeg') returning id into v_p1;
  insert into public.photos (event_id, uploaded_by, storage_path, display_path, thumb_path, file_name, file_size, mime_type)
  values (v_ev, v_guest, v_ev || '/b-' || v_tag || '.jpg', v_ev || '/b-' || v_tag || '.jpg.display.jpg',
          v_ev || '/b-' || v_tag || '.jpg.thumb.jpg', 'b.jpg', 1, 'image/jpeg') returning id into v_p2;
  begin
    insert into public.photos (event_id, uploaded_by, storage_path, display_path, file_name, file_size, mime_type)
    values (v_ev, v_guest, v_ev || '/c-' || v_tag || '.jpg', 'other-event/x.jpg.display.jpg', 'c.jpg', 1, 'image/jpeg');
    v_fail := v_fail || 'display_path pointing elsewhere was accepted; ';
  exception when check_violation then null;
  end;

  -- ---- (6) the TV: valid token returns approved photos, no names / originals
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select count(*) from public.slideshow_info(%L)', v_tok), true);
  if v_r <> 'ok:1' then v_fail := v_fail || 'anon slideshow_info(valid) -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select count(*) from public.slideshow_feed(%L)', v_tok), true);
  if v_r <> 'ok:2' then v_fail := v_fail || 'anon slideshow_feed(valid) -> ' || v_r || ' (want 2); '; end if;
  v_r := pg_temp.try_as('anon', '{"role":"anon"}', format('select count(*) from public.slideshow_ids(%L)', v_tok), true);
  if v_r <> 'ok:2' then v_fail := v_fail || 'anon slideshow_ids(valid) -> ' || v_r || ' (want 2); '; end if;
  if exists (
    select 1 from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('slideshow_info', 'slideshow_feed', 'slideshow_ids')
       and (p.proargnames::text ~* '(storage_path|uploaded_by|file_name|full_name|email|display_name)')
  ) then v_fail := v_fail || 'an anon RPC exposes a forbidden column; '; end if;

  -- ---- (7) hold_new: a guest INSERT can never end up approved; approve/hide bump changed_at
  perform set_config('request.jwt.claims', v_claims_owner, true);
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform public.update_slideshow_settings(v_ev, true, null, null);
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true); -- auth.role() reads this first; try_as() leaves it stale
  perform set_config('request.jwt.claim.sub', '', true);
  insert into public.photos (event_id, uploaded_by, storage_path, file_name, file_size, mime_type, slideshow_approved, slideshow_changed_at)
  values (v_ev, v_guest, v_ev || '/d-' || v_tag || '.jpg', 'd.jpg', 1, 'image/jpeg', true, '2001-01-01') returning id into v_p3;
  select count(*) into v_n from public.photos where id = v_p3 and not slideshow_approved and slideshow_changed_at > now() - interval '1 minute';
  if v_n <> 1 then v_fail := v_fail || 'hold_new insert was approved or kept a forged slideshow_changed_at; '; end if;
  select count(*) into v_n from public.slideshow_feed(v_tok) f where f.photo_id = v_p3;
  if v_n <> 0 then v_fail := v_fail || 'held photo is in the feed; '; end if;
  select count(*) into v_n from public.slideshow_ids(v_tok) i where i = v_p3;
  if v_n <> 0 then v_fail := v_fail || 'held photo is in slideshow_ids; '; end if;

  -- guests cannot UPDATE photos at all (no policy): 0 rows affected, nothing changes
  v_r := pg_temp.try_as('authenticated', v_claims_guest,
           format('update public.photos set slideshow_approved = true where id = %L', v_p3));
  if v_r <> 'ok:0' then v_fail := v_fail || 'guest UPDATE of photos -> ' || v_r || ' (want ok:0); '; end if;

  -- owner can approve (via the existing manage policy) and it bumps changed_at
  select slideshow_changed_at into v_t0 from public.photos where id = v_p3;
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set slideshow_approved = true, slideshow_changed_at = %L where id = %L', '2001-01-01', v_p3));
  if v_r <> 'ok:1' then v_fail := v_fail || 'owner approve -> ' || v_r || '; '; end if;
  select slideshow_changed_at into v_t1 from public.photos where id = v_p3;
  if not (v_t1 >= v_t0 and v_t1 > '2002-01-01') then v_fail := v_fail || 'approve did not bump changed_at (client value must be ignored); '; end if;
  select count(*) into v_n from public.slideshow_feed(v_tok, v_t0 - interval '1 second') f where f.photo_id = v_p3;
  if v_n <> 1 then v_fail := v_fail || 'approved photo missing from feed with p_since; '; end if;
  -- owner hides: gone from feed and ids
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set slideshow_approved = false where id = %L', v_p3));
  select count(*) into v_n from public.slideshow_ids(v_tok) i where i = v_p3;
  if v_r <> 'ok:1' or v_n <> 0 then v_fail := v_fail || 'owner hide failed; '; end if;

  -- owner may set thumb_path/display_path (pinned) but nothing else
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set display_path = storage_path || %L where id = %L', '.display.jpg', v_p1));
  if v_r <> 'ok:1' then v_fail := v_fail || 'owner set display_path -> ' || v_r || '; '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set display_path = %L where id = %L', 'other-event/x.jpg.display.jpg', v_p1));
  if v_r <> '23514' then v_fail := v_fail || 'owner display_path to another file -> ' || v_r || ' (want 23514); '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set storage_path = %L where id = %L', 'other-event/x.jpg', v_p1));
  if v_r <> '42501' then v_fail := v_fail || 'owner storage_path rewrite -> ' || v_r || ' (want 42501); '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set event_id = %L where id = %L', v_ev_gr, v_p1));
  if v_r <> '42501' then v_fail := v_fail || 'owner event_id move -> ' || v_r || ' (want 42501); '; end if;
  v_r := pg_temp.try_as('authenticated', v_claims_owner,
           format('update public.photos set uploaded_by = %L where id = %L', v_owner, v_p1));
  if v_r <> '42501' then v_fail := v_fail || 'owner uploaded_by rewrite -> ' || v_r || ' (want 42501); '; end if;

  -- ---- (8) invalid tokens / states return NOTHING from every anon RPC
  -- bad token, short token, upper-case, empty, null
  for v_r in select unnest(array[v_bad, 'abc', upper(v_tok), '', null]) loop
    v_n := 0;
    select (select count(*) from public.slideshow_info(v_r)) + (select count(*) from public.slideshow_feed(v_r, null))
         + (select count(*) from public.slideshow_ids(v_r)) into v_n;
    if v_n <> 0 then v_fail := v_fail || 'bad token returned rows (' || coalesce(left(v_r, 6), 'null') || '); '; end if;
  end loop;

  -- unpaid
  update public.events set is_paid = false, payment_status = 'pending_payment' where id = v_ev;
  select (select count(*) from public.slideshow_info(v_tok)) + (select count(*) from public.slideshow_feed(v_tok, null))
       + (select count(*) from public.slideshow_ids(v_tok)) into v_n;
  if v_n <> 0 then v_fail := v_fail || 'unpaid event still served; '; end if;
  update public.events set is_paid = true, payment_status = 'completed' where id = v_ev;
  select count(*) into v_n from public.slideshow_info(v_tok);
  if v_n <> 1 then v_fail := v_fail || 'could not restore paid event for next checks (billing trigger?); '; end if;

  -- non-unlimited tier
  -- (The billing trigger forbids changing an event's tier after creation, even for service_role,
  --  so use the paid GROWTH event with a hand-inserted row instead.)
  insert into public.event_slideshows (event_id, token) values (v_ev_gr, pg_catalog.repeat('a', 64));
  select (select count(*) from public.slideshow_info(pg_catalog.repeat('a', 64))) + (select count(*) from public.slideshow_feed(pg_catalog.repeat('a', 64), null))
       + (select count(*) from public.slideshow_ids(pg_catalog.repeat('a', 64))) into v_n;
  if v_n <> 0 then v_fail := v_fail || 'non-unlimited tier still served; '; end if;
  delete from public.event_slideshows where event_id = v_ev_gr;

  -- expired
  update public.events set expiry_date = now() - interval '1 minute' where id = v_ev;
  select (select count(*) from public.slideshow_info(v_tok)) + (select count(*) from public.slideshow_feed(v_tok, null))
       + (select count(*) from public.slideshow_ids(v_tok)) into v_n;
  if v_n <> 0 then v_fail := v_fail || 'expired event still served; '; end if;
  update public.events set expiry_date = now() + interval '30 days' where id = v_ev;

  -- ---- (9) New link kills the old token; disable kills the new one
  perform set_config('request.jwt.claims', v_claims_owner, true);
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  v_tok2 := public.enable_slideshow(v_ev);
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true); -- auth.role() reads this first; try_as() leaves it stale
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into v_n from public.slideshow_info(v_tok);
  if v_tok2 = v_tok or v_n <> 0 then v_fail := v_fail || 'old token still works after New link; '; end if;
  select count(*) into v_n from public.slideshow_info(v_tok2);
  if v_n <> 1 then v_fail := v_fail || 'new token does not work; '; end if;
  perform set_config('request.jwt.claims', v_claims_owner, true);
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform public.disable_slideshow(v_ev);
  select count(*) into v_n from public.get_slideshow_settings(v_ev) s where not s.enabled and s.token is null;
  if v_n <> 1 then v_fail := v_fail || 'disabled settings should hide the token; '; end if;
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true); -- auth.role() reads this first; try_as() leaves it stale
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into v_n from public.slideshow_info(v_tok2);
  if v_n <> 0 then v_fail := v_fail || 'revoked token still works; '; end if;
  select (select count(*) from public.slideshow_feed(v_tok2, null)) + (select count(*) from public.slideshow_ids(v_tok2)) into v_n;
  if v_n <> 0 then v_fail := v_fail || 'revoked token still served by feed/ids; '; end if;

  -- ---- (10) settings stored before first enable leave NO usable link
  perform set_config('request.jwt.claims', v_claims_owner, true);
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  select count(*) into v_n from public.get_slideshow_settings(v_ev_gr) s where not s.enabled and s.token is null;
  if v_n <> 1 then v_fail := v_fail || 'get_slideshow_settings for never-enabled event wrong; '; end if;
  perform set_config('request.jwt.claims', v_svc, true);
  perform set_config('request.jwt.claim.role', 'service_role', true); -- auth.role() reads this first; try_as() leaves it stale
  perform set_config('request.jwt.claim.sub', '', true);

  -- ---- (11) orphan sweep helper counts display files as referenced
  if not public.event_photo_path_is_referenced(v_ev || '/b-' || v_tag || '.jpg.display.jpg') then
    v_fail := v_fail || 'event_photo_path_is_referenced ignores display_path; ';
  end if;
  if public.event_photo_path_is_referenced(v_ev || '/nope-' || v_tag || '.jpg.display.jpg') then
    v_fail := v_fail || 'event_photo_path_is_referenced true for an unknown path; ';
  end if;

  -- ---- (12) eligibility function
  if public.tier_has_slideshow('free') or public.tier_has_slideshow('starter') or public.tier_has_slideshow('growth')
     or public.tier_has_slideshow(null) or not public.tier_has_slideshow('unlimited') then
    v_fail := v_fail || 'tier_has_slideshow wrong; ';
  end if;

  if v_fail = '' then
    raise exception 'VERIFY PASS: live slideshow behaved as specified (rolled back)';
  else
    raise exception 'VERIFY FAIL: %', v_fail;
  end if;
end
$$;
