begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
-- A project-scoped key is generated inside Postgres. It does not enter workflow logs, clients, or the cron job text.
create or replace function anjian_internal.dispatch_due_wechat()
returns void language plpgsql security definer set search_path=pg_catalog,anjian_internal as $$
begin
  if exists(select 1 from wechat_subscription where enabled and binding is not null and next_at<=now()) then
    perform net.http_post(
      url:='https://__PROJECT_REF__.supabase.co/functions/v1/digest-wechat/dispatch',
      headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(select secret from wechat_scheduler_key where singleton)),
      body:='{}'::jsonb,timeout_milliseconds:=35000);
  end if;
end $$;
revoke all on function anjian_internal.dispatch_due_wechat() from public,anon,authenticated;
select cron.schedule('anjian-wechat-daily-digest','* * * * *','select anjian_internal.dispatch_due_wechat()');
commit;
