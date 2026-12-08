-- ============================================================================
-- Live Slideshow (Dec 2026) -- backend half. Spec + fixed API contract:
-- LIVE_SLIDESHOW_SPEC.md (Appendix A).
--
-- WHY: guests' photos appear within seconds on a full-screen slideshow the organizer
-- opens on a TV/projector. Eligibility is "paid event on the 'unlimited' tier"
-- (The Whole Reel), decided HERE in the database, never only in app code.
--
-- WHAT (one apply; idempotent; re-runnable):
--   1. public.tier_has_slideshow(tier)              eligibility, single source of truth
--   2. public.event_slideshows                      one row per event: token + settings.
--                                                   RLS ON, NO policies, no grants: reachable
--                                                   only through the SECURITY DEFINER RPCs below
--   3. photos.display_path / slideshow_approved / slideshow_changed_at
--      (+ CHECK pinning display_path to "<storage_path>.display.jpg", + backfill)
--   4. BEFORE INSERT trigger on photos: slideshow_approved := NOT hold_new (a guest can
--      never insert themselves as approved); slideshow_changed_at := now()
--   5. BEFORE UPDATE trigger on photos: bumps slideshow_changed_at when slideshow_approved
--      changes, AND (client roles only) restricts what an event owner may change through
--      their existing "manage photos" policy to slideshow_approved / thumb_path / display_path
--   6. Seven RPCs: enable_slideshow, get_slideshow_settings, update_slideshow_settings,
--      disable_slideshow (authenticated owner) and slideshow_info, slideshow_feed,
--      slideshow_ids (anon + authenticated, the TV)
--   7. Orphan-sweep fix: event_photo_path_is_referenced() and list_orphan_event_photos()
--      now also treat display_path as referenced. WITHOUT THIS the hourly purge job would
--      delete every *.display.jpg after 7 days as an "orphan".
--
-- DEPLOY ORDER: apply this file BEFORE deploying the frontend that writes display_path
-- (an INSERT naming display_path fails until the column exists), and redeploy the
-- purge-expired-events Edge Function (it now removes display_path objects).
--
-- SYNC POINT: tier_has_slideshow() must match `liveSlideshow` in
-- src/services/pricingTiers.js (unlimited only). Widening to Big Day later = change
-- this function AND that flag.
--
-- SECURITY NOTES
--   * Anon RPCs return photo ids, display_path/thumb_path (public-read bucket objects) and
--     timestamps only. Never uploader names, never storage_path (the original).
--   * Every anon call re-checks token + not revoked + event paid + tier eligible + not past
--     expiry_date. Invalid in any way -> zero rows (no error detail, no oracle).
--   * Token = two gen_random_uuid() values, dashes removed: 64 hex chars, ~244 bits of CSPRNG
--     entropy (a v4 uuid fixes 6 bits). Tokens are never logged by these functions.
--   * "Hide" is not "delete": the bucket is public-read by exact path.
--   * Owners can only change slideshow_approved / thumb_path / display_path on photos via
--     the client API (trigger below), so they cannot re-point storage_path at another
--     event's file. service_role / postgres / SQL editor are unrestricted.
--
-- ROLLBACK (the new columns are additive; app code that does not use them keeps working):
--   drop trigger if exists trg_photos_slideshow_before_update on public.photos;
--   drop trigger if exists trg_photos_slideshow_before_insert on public.photos;
--   drop function if exists public.photos_slideshow_before_update();
--   drop function if exists public.photos_slideshow_before_insert();
--   drop function if exists public.slideshow_ids(text);
--   drop function if exists public.slideshow_feed(text, timestamptz);
--   drop function if exists public.slideshow_info(text);
--   drop function if exists public.disable_slideshow(uuid);
--   drop function if exists public.update_slideshow_settings(uuid, boolean, integer, boolean);
--   drop function if exists public.get_slideshow_settings(uuid);
--   drop function if exists public.enable_slideshow(uuid);
--   drop function if exists public._slideshow_require_owner(uuid);
--   drop function if exists public._slideshow_valid(text);
--   drop table if exists public.event_slideshows;
--   drop function if exists public.tier_has_slideshow(text);
--   -- Before dropping display_path, remove the *.display.jpg objects through the Storage
--   -- API (never delete storage rows with SQL), or leave the columns in place:
--   alter table public.photos drop constraint if exists photos_display_path_matches_storage_path;
--   drop index if exists public.photos_display_path_idx;
--   drop index if exists public.photos_slideshow_feed_idx;
--   alter table public.photos drop column if exists display_path,
--                             drop column if exists slideshow_approved,
--                             drop column if exists slideshow_changed_at;
--   -- and re-run storage-delete-policy-2026-11.sql to restore the previous
--   -- event_photo_path_is_referenced() / list_orphan_event_photos() (create or replace;
--   -- safe once no row has a display_path).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Eligibility (SYNC POINT with liveSlideshow in pricingTiers.js)
-- ---------------------------------------------------------------------------
create or replace function public.tier_has_slideshow(p_tier text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_tier = 'unlimited', false);
$$;

-- ---------------------------------------------------------------------------
-- 2. event_slideshows: service/definer-only (same pattern as event_discounts)
-- ---------------------------------------------------------------------------
create table if not exists public.event_slideshows (
  event_id           uuid primary key references public.events(id) on delete cascade,
  token              text not null unique,
  hold_new           boolean not null default false,
  show_qr            boolean not null default true,
  seconds_per_photo  integer not null default 8 check (seconds_per_photo in (5, 8, 12)),
  created_at         timestamptz not null default now(),
  revoked_at         timestamptz,
  constraint event_slideshows_token_is_64_hex check (token ~ '^[0-9a-f]{64}$')
);

alter table public.event_slideshows enable row level security;
-- No policies: only SECURITY DEFINER functions and service_role/postgres ever touch it.
revoke all on public.event_slideshows from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. photos columns
-- ---------------------------------------------------------------------------
alter table public.photos add column if not exists display_path text;
alter table public.photos add column if not exists slideshow_approved boolean not null default true;

do $$
begin
  -- Added (and backfilled to uploaded_at) exactly once; a re-run does not rewrite history.
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'photos' and column_name = 'slideshow_changed_at'
  ) then
    alter table public.photos add column slideshow_changed_at timestamptz not null default now();
    update public.photos
       set slideshow_changed_at = coalesce(uploaded_at, created_at, now());
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'photos_display_path_matches_storage_path'
      and conrelid = 'public.photos'::regclass
  ) then
    alter table public.photos
      add constraint photos_display_path_matches_storage_path
      check (display_path is null or display_path = storage_path || '.display.jpg');
  end if;
end
$$;

create index if not exists photos_display_path_idx on public.photos (display_path) where display_path is not null;
create index if not exists photos_slideshow_feed_idx
  on public.photos (event_id, slideshow_changed_at desc) where slideshow_approved;

-- ---------------------------------------------------------------------------
-- 4. BEFORE INSERT: a new photo is approved unless the event holds new photos.
--    SECURITY DEFINER because the inserting guest cannot read event_slideshows.
--    Unconditional: whatever the client sent for these two columns is overwritten.
-- ---------------------------------------------------------------------------
create or replace function public.photos_slideshow_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.slideshow_approved := not coalesce(
    (select s.hold_new from public.event_slideshows s where s.event_id = new.event_id),
    false
  );
  new.slideshow_changed_at := pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists trg_photos_slideshow_before_insert on public.photos;
create trigger trg_photos_slideshow_before_insert
  before insert on public.photos
  for each row
  execute function public.photos_slideshow_before_insert();

-- ---------------------------------------------------------------------------
-- 5. BEFORE UPDATE:
--    (a) client roles (anon/authenticated, i.e. anything arriving through the API): the only
--        columns that may change are slideshow_approved, thumb_path, display_path. The
--        owner's FOR ALL policy would otherwise let them rewrite storage_path/event_id/etc.
--        (e.g. point a row at another event's file, which the purge job would then delete).
--        Deliberately SECURITY INVOKER so current_user is the API role; service_role,
--        postgres and the SQL editor are not restricted. Written as "everything except
--        these columns is unchanged", so any column added later is protected by default.
--    (b) slideshow_changed_at is server-managed: bumped to now() whenever slideshow_approved
--        changes, and a client can never set it directly.
-- ---------------------------------------------------------------------------
create or replace function public.photos_slideshow_before_update()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_mutable constant text[] := array['slideshow_approved', 'thumb_path', 'display_path', 'slideshow_changed_at'];
begin
  if current_user in ('anon', 'authenticated') then
    if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_mutable)
         is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_mutable) then
      raise exception 'photos: only slideshow_approved, thumb_path and display_path can be changed'
        using errcode = '42501';
    end if;
    new.slideshow_changed_at := old.slideshow_changed_at;
  end if;

  if new.slideshow_approved is distinct from old.slideshow_approved then
    new.slideshow_changed_at := pg_catalog.now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_photos_slideshow_before_update on public.photos;
create trigger trg_photos_slideshow_before_update
  before update on public.photos
  for each row
  execute function public.photos_slideshow_before_update();

-- ---------------------------------------------------------------------------
-- 6. RPCs
-- ---------------------------------------------------------------------------

-- Internal: resolves a token to its event iff everything is valid RIGHT NOW. Zero rows
-- otherwise. Not callable by clients (revoked below); the anon RPCs call it as definer.
create or replace function public._slideshow_valid(p_token text)
returns table (event_id uuid, event_name text, seconds_per_photo integer, show_qr boolean)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.name, s.seconds_per_photo, s.show_qr
    from public.event_slideshows s
    join public.events e on e.id = s.event_id
   where p_token ~ '^[0-9a-f]{64}$'
     and s.token = p_token
     and s.revoked_at is null
     and e.is_paid is true
     and public.tier_has_slideshow(e.tier)
     and e.expiry_date > pg_catalog.now();
$$;

-- Internal: raises unless the caller is a signed-in, non-anonymous owner of the event.
-- Same message for "no such event" and "not yours" so ids cannot be probed.
create or replace function public._slideshow_require_owner(p_event_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'not_allowed: sign in to manage the slideshow' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.events e where e.id = p_event_id and e.created_by = v_uid
  ) then
    raise exception 'not_allowed: event not found or not yours' using errcode = '42501';
  end if;
end;
$$;

-- (a) Turn on, or issue a NEW link (the old token stops working immediately).
create or replace function public.enable_slideshow(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event record;
  v_token text;
begin
  perform public._slideshow_require_owner(p_event_id);

  select e.tier, e.is_paid into v_event from public.events e where e.id = p_event_id;
  if v_event.is_paid is not true then
    raise exception 'payment_required: this event has not been paid for yet' using errcode = '22023';
  end if;
  if not public.tier_has_slideshow(v_event.tier) then
    raise exception 'tier_not_eligible: the live slideshow is included with The Whole Reel' using errcode = '22023';
  end if;

  v_token := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
          || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');

  insert into public.event_slideshows as s (event_id, token)
  values (p_event_id, v_token)
  on conflict (event_id) do update
     set token = excluded.token, revoked_at = null;

  return v_token;
end;
$$;

-- (b) Owner reads the settings; the token is only revealed while the slideshow is on.
create or replace function public.get_slideshow_settings(p_event_id uuid)
returns table (enabled boolean, token text, hold_new boolean, seconds_per_photo integer, show_qr boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public._slideshow_require_owner(p_event_id);

  return query
    select (s.revoked_at is null),
           case when s.revoked_at is null then s.token else null end,
           s.hold_new, s.seconds_per_photo, s.show_qr
      from public.event_slideshows s
     where s.event_id = p_event_id;

  if not found then
    return query select false, null::text, false, 8, true;
  end if;
end;
$$;

-- (c) Owner changes settings. NULL argument = leave unchanged. If the slideshow was never
-- enabled, the settings are stored on a row that is already revoked (so no usable link
-- exists until enable_slideshow() is called).
create or replace function public.update_slideshow_settings(
  p_event_id          uuid,
  p_hold_new          boolean,
  p_seconds_per_photo integer,
  p_show_qr           boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._slideshow_require_owner(p_event_id);

  if p_seconds_per_photo is not null and p_seconds_per_photo not in (5, 8, 12) then
    raise exception 'invalid seconds_per_photo: must be 5, 8 or 12' using errcode = '22023';
  end if;

  insert into public.event_slideshows as s (event_id, token, hold_new, seconds_per_photo, show_qr, revoked_at)
  values (
    p_event_id,
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
      || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
    coalesce(p_hold_new, false),
    coalesce(p_seconds_per_photo, 8),
    coalesce(p_show_qr, true),
    pg_catalog.now()
  )
  on conflict (event_id) do update
     set hold_new          = coalesce(p_hold_new, s.hold_new),
         seconds_per_photo = coalesce(p_seconds_per_photo, s.seconds_per_photo),
         show_qr           = coalesce(p_show_qr, s.show_qr);
end;
$$;

-- (d) Turn off: the link stops working on the next poll.
create or replace function public.disable_slideshow(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._slideshow_require_owner(p_event_id);

  update public.event_slideshows s
     set revoked_at = pg_catalog.now()
   where s.event_id = p_event_id and s.revoked_at is null;
end;
$$;

-- (e) The TV: what to show in the header. Zero rows for any invalid case.
create or replace function public.slideshow_info(p_token text)
returns table (event_id uuid, event_name text, seconds_per_photo integer, show_qr boolean)
language sql
stable
security definer
set search_path = public
as $$
  select v.event_id, v.event_name, v.seconds_per_photo, v.show_qr
    from public._slideshow_valid(p_token) v;
$$;

-- (f) The TV: approved photos, newest change first, optionally only those changed after p_since.
create or replace function public.slideshow_feed(p_token text, p_since timestamptz default null)
returns table (photo_id uuid, display_path text, thumb_path text, changed_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.display_path, p.thumb_path, p.slideshow_changed_at
    from public.photos p
   where p.event_id = (select v.event_id from public._slideshow_valid(p_token) v)
     and p.slideshow_approved
     and (p_since is null or p.slideshow_changed_at > p_since)
   order by p.slideshow_changed_at desc, p.id
   limit 300;
$$;

-- (g) The TV: ids of all approved photos, so it can drop ones that were hidden or deleted.
create or replace function public.slideshow_ids(p_token text)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select p.id
    from public.photos p
   where p.event_id = (select v.event_id from public._slideshow_valid(p_token) v)
     and p.slideshow_approved
   order by p.slideshow_changed_at desc, p.id
   limit 1000;
$$;

-- Grants (Supabase grants execute on new public functions to anon/authenticated by default,
-- so revoke explicitly, then grant exactly what the contract says).
revoke all on function public._slideshow_valid(text)                                   from public, anon, authenticated;
revoke all on function public._slideshow_require_owner(uuid)                           from public, anon, authenticated;
revoke all on function public.enable_slideshow(uuid)                                   from public, anon, authenticated;
revoke all on function public.get_slideshow_settings(uuid)                             from public, anon, authenticated;
revoke all on function public.update_slideshow_settings(uuid, boolean, integer, boolean) from public, anon, authenticated;
revoke all on function public.disable_slideshow(uuid)                                  from public, anon, authenticated;
revoke all on function public.slideshow_info(text)                                     from public, anon, authenticated;
revoke all on function public.slideshow_feed(text, timestamptz)                        from public, anon, authenticated;
revoke all on function public.slideshow_ids(text)                                      from public, anon, authenticated;
revoke all on function public.photos_slideshow_before_insert()                         from public, anon, authenticated;
revoke all on function public.photos_slideshow_before_update()                         from public, anon, authenticated;

grant execute on function public.enable_slideshow(uuid)                                   to authenticated;
grant execute on function public.get_slideshow_settings(uuid)                             to authenticated;
grant execute on function public.update_slideshow_settings(uuid, boolean, integer, boolean) to authenticated;
grant execute on function public.disable_slideshow(uuid)                                  to authenticated;
grant execute on function public.slideshow_info(text)                                     to anon, authenticated;
grant execute on function public.slideshow_feed(text, timestamptz)                        to anon, authenticated;
grant execute on function public.slideshow_ids(text)                                      to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Orphan sweep must know about display_path (see storage-delete-policy-2026-11.sql)
-- ---------------------------------------------------------------------------
create or replace function public.event_photo_path_is_referenced(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.photos p
    where p.storage_path = p_name or p.thumb_path = p_name or p.display_path = p_name
  );
$$;

revoke all on function public.event_photo_path_is_referenced(text) from public, anon;
grant execute on function public.event_photo_path_is_referenced(text) to authenticated, service_role;

create or replace function public.list_orphan_event_photos(p_older_than_days integer default 7, p_limit integer default 100)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'event-photos'
    and o.created_at < now() - make_interval(days => greatest(p_older_than_days, 1))
    and o.name not like '%.emptyFolderPlaceholder'
    and not exists (
      select 1 from public.photos p
      where p.storage_path = o.name or p.thumb_path = o.name or p.display_path = o.name
    )
  order by o.created_at
  limit least(greatest(p_limit, 1), 500);
$$;

revoke all on function public.list_orphan_event_photos(integer, integer) from public, anon, authenticated;
grant execute on function public.list_orphan_event_photos(integer, integer) to service_role;

notify pgrst, 'reload schema';

-- ============================================================================
-- VERIFICATION (read-only SELECTs; run each after applying, in the SQL editor as postgres).
-- The full behavioural check (rolled back, creates throwaway rows) is
-- live-slideshow.verify.sql.
-- ============================================================================

-- V1. anon / authenticated have NO privilege on event_slideshows. Expect all false.
--   select r, has_table_privilege(r, 'public.event_slideshows', p) as allowed
--     from (values ('anon'), ('authenticated')) a(r),
--          (values ('select'), ('insert'), ('update'), ('delete')) b(p);

-- V2. Execute rights. Expect: owner RPCs (enable/get/update/disable) true only for
--     authenticated; slideshow_info/feed/ids true for anon and authenticated;
--     _slideshow_valid, _slideshow_require_owner and the two trigger functions false for both.
--   select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute') as can_execute
--     from pg_proc p cross join pg_roles r
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('enable_slideshow', 'get_slideshow_settings', 'update_slideshow_settings',
--                        'disable_slideshow', 'slideshow_info', 'slideshow_feed', 'slideshow_ids',
--                        '_slideshow_valid', '_slideshow_require_owner',
--                        'photos_slideshow_before_insert', 'photos_slideshow_before_update')
--      and r.rolname in ('anon', 'authenticated')
--    order by p.proname, r.rolname;

-- V3. RLS is on with no policies. Expect relrowsecurity = true, policies = 0.
--   select c.relrowsecurity,
--          (select count(*) from pg_policies where schemaname = 'public' and tablename = 'event_slideshows') as policies
--     from pg_class c where c.oid = 'public.event_slideshows'::regclass;

-- V4. A bad token returns nothing from every anon RPC. Expect 0, 0, 0.
--   select (select count(*) from public.slideshow_info(repeat('0', 64))),
--          (select count(*) from public.slideshow_feed(repeat('0', 64), null)),
--          (select count(*) from public.slideshow_ids(repeat('0', 64)));

-- V5. The constraint, triggers and backfill are in place. Expect 1, 2, 0.
--   select (select count(*) from pg_constraint where conname = 'photos_display_path_matches_storage_path'),
--          (select count(*) from pg_trigger where tgrelid = 'public.photos'::regclass
--             and tgname in ('trg_photos_slideshow_before_insert', 'trg_photos_slideshow_before_update')),
--          (select count(*) from public.photos where slideshow_changed_at is null);

-- V6. Eligibility. Expect false, false, false, true.
--   select public.tier_has_slideshow('free'), public.tier_has_slideshow('starter'),
--          public.tier_has_slideshow('growth'), public.tier_has_slideshow('unlimited');

-- V7. The orphan sweep now counts display files as referenced (run the pre-existing
--     sweep query and confirm no *.display.jpg that a photos row points at is listed).
--   select * from public.list_orphan_event_photos(1, 500) where list_orphan_event_photos like '%.display.jpg';
