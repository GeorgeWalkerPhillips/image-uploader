-- ============================================================================
-- Nudge emails for events created but never paid (Nov 2026)
--
-- WHY: guests cannot join an unpaid paid-tier event, so an organizer who
-- abandons checkout silently ends up with a dead QR code on the day. The
-- nudge-unpaid-events Edge Function emails them: once about a day after they
-- create the event ("day1") and once more when the event is within 7 days
-- ("pre_event"). Never more than those two per event; stops once paid.
--
-- Contents (re-runnable; apply BATCH 1-3 in order, BATCH 4 after deploying the function):
--   BATCH 1  public.event_nudges            what has been sent (service_role only)
--   BATCH 2  public.unpaid_event_nudge_candidates()  who is due now
--   BATCH 3  grants
--   BATCH 4  pg_cron job nudge-unpaid-events-daily (07:30 UTC = 09:30 SAST)
--
-- ONE-TIME SETUP before BATCH 4 (service_role_key Vault secret already exists):
--   select vault.create_secret(
--     'https://<your-project-ref>.supabase.co/functions/v1/nudge-unpaid-events',
--     'nudge_unpaid_events_function_url');
--   supabase secrets set NUDGE_REPLY_TO=<inbox you read> --project-ref <ref>
--
-- WHEN SOMEONE REPLIES "STOP" (the emails promise this), suppress them for good:
--   insert into public.event_nudges (event_id, kind)
--   values ('<event-id>', 'day1'), ('<event-id>', 'pre_event') on conflict do nothing;
-- Read the NUDGE_REPLY_TO inbox daily. Before enabling the cron job, run the
-- function once by hand and review who it emailed (or inspect the candidates:
-- select event_id, kind from public.unpaid_event_nudge_candidates();).
--
-- IF YOU HAVE ALREADY CONTACTED SOMEONE BY HAND, record it so they are not
-- also emailed automatically (example; use the real event id):
--   insert into public.event_nudges (event_id, kind) values ('<event-id>', 'day1')
--   on conflict do nothing;
--
-- SYNC POINT: tier keys mirror TIER_CONFIG (paystackPayment.ts); no prices are
-- stored here. ROLLBACK: select cron.unschedule('nudge-unpaid-events-daily');
-- then drop function public.unpaid_event_nudge_candidates(); drop table public.event_nudges;
-- ============================================================================

-- BATCH 1
create table if not exists public.event_nudges (
  event_id uuid not null references public.events(id) on delete cascade,
  kind     text not null check (kind in ('day1', 'pre_event')),
  sent_at  timestamptz not null default now(),
  primary key (event_id, kind)
);

alter table public.event_nudges enable row level security;
-- No policies: only service_role (which bypasses RLS) ever reads or writes this.
revoke all on public.event_nudges from anon, authenticated;

-- BATCH 2
create or replace function public.unpaid_event_nudge_candidates()
returns table (
  event_id    uuid,
  event_name  text,
  tier        text,
  start_date  timestamptz,
  owner_email text,
  kind        text
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.name, e.tier, e.start_date, u.email::text, k.kind
  from public.events e
  join auth.users u on u.id = e.created_by
  cross join lateral (
    select case
      when e.start_date <= now() + interval '7 days' then 'pre_event'
      else 'day1'
    end as kind
  ) k
  where e.is_paid is not true
    and e.payment_status is distinct from 'completed'
    and e.tier in ('starter', 'growth', 'unlimited')
    and e.created_at <= now() - interval '24 hours'
    and e.created_at >= now() - interval '14 days'    -- never blast months-old signups on first run
    and e.start_date >= now() + interval '1 day'      -- still ahead, not in the final day
    and coalesce(u.is_anonymous, false) = false
    and u.email is not null
    and u.email_confirmed_at is not null              -- only addresses the owner has confirmed
    and not exists (                                  -- a payment is on record: reconcile handles it
      select 1 from public.payments p
      where p.event_id = e.id and p.status = 'succeeded'
    )
    and not exists (
      select 1 from public.event_nudges n
      where n.event_id = e.id and n.kind = k.kind
    )
  order by e.start_date
  limit 50;
$$;

-- BATCH 3
revoke all on function public.unpaid_event_nudge_candidates() from public, anon, authenticated;
grant execute on function public.unpaid_event_nudge_candidates() to service_role;

-- BATCH 4
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'nudge-unpaid-events-daily') then
    perform cron.schedule(
      'nudge-unpaid-events-daily',
      '30 7 * * *',
      $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'nudge_unpaid_events_function_url'),
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'),
          'Content-Type', 'application/json'
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
      );
      $cron$
    );
  end if;
end $$;
