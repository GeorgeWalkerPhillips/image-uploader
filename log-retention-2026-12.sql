-- ============================================================================
-- Log retention (Dec 2026)
--
-- WHY: error_logs (user id, event id, URL, browser) and audit_logs (user id,
-- action, IP) were kept forever. POPIA s14 says personal information must not
-- be kept longer than needed. The Privacy Policy now promises: error logs
-- deleted after 90 days, audit logs after 12 months. This job makes that true.
--
-- Apply BEFORE (or together with) deploying the policy wording that says so.
-- Re-runnable. Pure SQL: no Edge Function, no secrets.
-- ROLLBACK: select cron.unschedule('log-retention-daily');
--
-- NOTE: error_logs rows are also used as a 24h alert de-dupe by
-- reconcile-paid-events; 90 days is far longer than that needs.
-- ============================================================================

create extension if not exists pg_cron;

create or replace function public.purge_old_logs()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.error_logs where created_at < now() - interval '90 days';
  delete from public.audit_logs where created_at < now() - interval '12 months';
$$;

revoke all on function public.purge_old_logs() from public, anon, authenticated;
grant execute on function public.purge_old_logs() to service_role;

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'log-retention-daily') then
    perform cron.schedule('log-retention-daily', '45 2 * * *', $cron$select public.purge_old_logs();$cron$);
  end if;
end $$;
