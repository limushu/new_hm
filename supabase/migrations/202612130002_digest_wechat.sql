-- Private delivery data. Only the hosted reminder function is granted RPC access.
create schema if not exists anjian_internal;
revoke all on schema anjian_internal from public, anon, authenticated;
create table anjian_internal.wechat_subscription (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  binding uuid unique, open_id text unique, since bigint,
  challenge uuid unique, consent_code text, expires timestamptz, started timestamptz,
  qr_ticket text, scanned_by text, attempts integer not null default 0,
  enabled boolean not null default false, local_time time not null default '08:00',
  zone text not null default 'Asia/Shanghai', next_at timestamptz,
  snapshot jsonb, observed_at timestamptz, source_device uuid
);
create index wechat_due on anjian_internal.wechat_subscription(next_at) where enabled and binding is not null;
create unique index wechat_scanned_code on anjian_internal.wechat_subscription(scanned_by,consent_code)
  where scanned_by is not null;
create table anjian_internal.wechat_delivery (
  owner_id uuid not null references auth.users(id) on delete cascade, day date not null,
  binding uuid not null, ticket uuid not null unique, created timestamptz not null default now(),
  state text not null check (state in ('checking','accepted','delivered','failed','unconfirmed')),
  message_id text, primary key(owner_id,day)
);
create index wechat_delivery_message on anjian_internal.wechat_delivery(message_id) where message_id is not null;
-- Callbacks can arrive before the response to the outbound HTTP request.
create table anjian_internal.wechat_receipt (
  message_id text primary key, open_id text not null, state text not null, received timestamptz not null default now()
);
create table anjian_internal.wechat_scheduler_key (
  singleton boolean primary key check(singleton),
  secret text not null default replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')
);
insert into anjian_internal.wechat_scheduler_key(singleton) values(true);
create function public.digest_wechat_worker_authorized(proof text)
returns boolean language sql security definer stable set search_path=pg_catalog,anjian_internal as $$
  select exists(select 1 from wechat_scheduler_key where secret=proof)
$$;
revoke all on function public.digest_wechat_worker_authorized(text) from public,anon,authenticated;
grant execute on function public.digest_wechat_worker_authorized(text) to service_role;
create function anjian_internal.wechat_due_at(z text, t time, completed boolean)
returns timestamptz language sql stable as $$
  select (((now() at time zone z)::date + case when completed then 1 else 0 end)+t) at time zone z
$$;
-- Only a counts histogram is synchronized. Today's buckets are computed at run time, even with the desktop off.
create function public.digest_wechat_claim()
returns jsonb language plpgsql security definer set search_path=pg_catalog,anjian_internal as $$
declare
  s wechat_subscription%rowtype;
  local_day date; claim_id uuid; overdue int; upcoming int; total_due int;
begin
  select * into s from wechat_subscription where enabled and binding is not null and snapshot is not null
    and next_at<=now() order by next_at for update skip locked limit 1;
  if not found then return '{}'::jsonb; end if;
  local_day:=(now() at time zone s.zone)::date;
  if (now() at time zone s.zone)::time<s.local_time then
    update wechat_subscription set next_at=wechat_due_at(s.zone,s.local_time,false) where owner_id=s.owner_id;
    return '{"skip":true}';
  end if;
  update wechat_subscription set next_at=wechat_due_at(s.zone,s.local_time,true) where owner_id=s.owner_id;
  claim_id:=gen_random_uuid();
  insert into wechat_delivery(owner_id,day,binding,ticket,state) values(s.owner_id,local_day,s.binding,claim_id,'checking')
    on conflict do nothing;
  if not found then return '{"skip":true}'; end if;
  select coalesce(sum(value::int) filter(where key::date<local_day),0),coalesce(sum(value::int) filter(where key::date>local_day),0),
    coalesce(sum(value::int) filter(where key::date=local_day),0) into overdue,upcoming,total_due from jsonb_each_text(s.snapshot->'byDate');
  return jsonb_build_object('owner',s.owner_id,'ticket',claim_id,'openid',s.open_id,'binding',s.binding,'day',local_day,
    'counts',jsonb_build_object('overdue',overdue+(s.snapshot->>'overdue')::int,'today',total_due,
      'upcoming',upcoming,'undated',(s.snapshot->>'undated')::int));
end $$;
revoke all on function public.digest_wechat_claim() from public,anon,authenticated;
grant execute on function public.digest_wechat_claim() to service_role;
create function public.digest_wechat_step(actor uuid, op text, args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,anjian_internal as $$
declare
  s wechat_subscription%rowtype;
  d wechat_delivery%rowtype;
  observed bigint;
  destination text;
  outcome text;
begin
  if op in ('scan','confirm','unfollow','receipt') then
    -- These operations are called only after verifying the encrypted WeChat event.
    destination := args->>'openid';
    observed := (args->>'time')::bigint;
    perform pg_advisory_xact_lock(hashtextextended(destination, 7319));
    if op='scan' then
      update wechat_subscription set scanned_by=destination where challenge=(args->>'challenge')::uuid
        and expires>now() and binding is null and (scanned_by is null or scanned_by=destination)
        and not exists(select 1 from wechat_subscription where open_id=destination);
    elsif op='confirm' then
      select * into s from wechat_subscription where scanned_by=destination and expires>now()
        and consent_code=args->>'code' and attempts<6 order by started desc limit 1 for update;
      if found and not exists(select 1 from wechat_subscription where open_id=destination) then
        update wechat_subscription set binding=challenge,open_id=destination,since=observed,
          challenge=null,scanned_by=null,consent_code=null,expires=null,qr_ticket=null where owner_id=s.owner_id;
        update wechat_subscription set scanned_by=null where scanned_by=destination;
        return '{"confirmed":true}';
      else
        update wechat_subscription set attempts=least(attempts+1,6) where scanned_by=destination and expires>now();
      end if;
      return jsonb_build_object('confirmed',exists(select 1 from wechat_subscription where open_id=destination));
    elsif op='unfollow' then
      update wechat_subscription set open_id=null,binding=null,since=null,snapshot=null,enabled=false,next_at=null,observed_at=null where open_id=destination and since<=observed;
      update wechat_subscription set scanned_by=null where scanned_by=destination and started<=to_timestamp(observed)+interval '1 second';
    else
      outcome:=args->>'state';
      if outcome not in ('delivered','failed') then raise exception 'invalid receipt'; end if;
      delete from wechat_receipt where received<now()-interval '1 day';
      insert into wechat_receipt(message_id,open_id,state) values(args->>'message',destination,outcome) on conflict do nothing;
      update wechat_delivery delivery set state=r.state from wechat_subscription subscription,wechat_receipt r
        where delivery.message_id=r.message_id and r.message_id=args->>'message' and subscription.open_id=r.open_id
        and delivery.owner_id=subscription.owner_id and delivery.binding=subscription.binding and delivery.state in ('checking','accepted','unconfirmed');
    end if;
    return '{}'::jsonb;
  end if;
  if actor is null then raise exception 'missing owner'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 117));
  if op='begin' then
    insert into wechat_subscription(owner_id) values(actor) on conflict do nothing;
  end if;
  select * into s from wechat_subscription where owner_id=actor for update;
  if op='begin' and s.binding is null and (s.challenge is null or s.expires<=now() or s.attempts>=6 or s.source_device is distinct from (args->>'device')::uuid) then
    if s.started>now()-interval '30 seconds' then return '{"error":"wechat_rate_limit"}'; end if;
    update wechat_subscription set challenge=(args->>'challenge')::uuid,consent_code=args->>'code',source_device=(args->>'device')::uuid,
      started=now(),expires=now()+interval '5 minutes',scanned_by=null,qr_ticket=null,attempts=0 where owner_id=actor;
  elsif op='ticket' then
    update wechat_subscription set qr_ticket=coalesce(qr_ticket,args->>'ticket') where owner_id=actor
      and challenge=(args->>'challenge')::uuid and expires>now();
  elsif op='cancel' then
    update wechat_subscription set challenge=null,expires=null,scanned_by=null,consent_code=null,qr_ticket=null
      where owner_id=actor and challenge=(args->>'challenge')::uuid;
  elsif op='unsubscribe' then
    update wechat_subscription set binding=null,open_id=null,since=null,snapshot=null,enabled=false,next_at=null,observed_at=null
      where owner_id=actor and binding=(args->>'binding')::uuid;
  elsif op='snapshot' then
    if s.binding is null or s.binding<>(args->>'binding')::uuid or s.source_device is distinct from (args->>'device')::uuid then return '{"active":false}'; end if;
    delete from wechat_delivery where owner_id=actor and day<current_date-15;
    if (args->'snapshot'->>'observedAt')::timestamptz>=coalesce(s.observed_at,'-infinity') then
      update wechat_subscription set snapshot=args->'snapshot',observed_at=(args->'snapshot'->>'observedAt')::timestamptz,
        enabled=(args->>'enabled')::boolean,local_time=(args->>'time')::time,zone=args->>'zone',
        next_at=wechat_due_at(args->>'zone',(args->>'time')::time,exists(select 1 from wechat_delivery where owner_id=actor and day=(now() at time zone (args->>'zone'))::date))
        where owner_id=actor;
    end if;
    return '{"active":true}';
  elsif op='eligible' then
    return jsonb_build_object('active',s.binding is not null and s.binding=(args->>'binding')::uuid and s.enabled);
  elsif op='record' then
    outcome:=args->>'state';
    if outcome not in ('accepted','failed','unconfirmed') then raise exception 'invalid outcome'; end if;
    select r.state into destination from wechat_receipt r where r.message_id=args->>'message' and r.open_id=s.open_id;
    update wechat_delivery set state=coalesce(destination,outcome),message_id=args->>'message'
      where owner_id=actor and ticket=(args->>'ticket')::uuid returning * into d;
    return jsonb_build_object('state',coalesce(d.state,'unconfirmed'));
  elsif op not in ('status','begin') then raise exception 'invalid operation'; end if;
  select * into s from wechat_subscription where owner_id=actor;
  return jsonb_build_object('binding',s.binding,'syncedAt',s.observed_at,'source',s.source_device=(args->>'device')::uuid,'challenge',case when s.expires>now() and s.attempts<6 and s.source_device=(args->>'device')::uuid then
    jsonb_build_object('id',s.challenge,'expiresAt',s.expires,'code',s.consent_code,'scanned',s.scanned_by is not null,'ticket',s.qr_ticket) end,
    'deliveries',coalesce((select jsonb_agg(jsonb_build_object('day',day,'state',case when state in ('checking','accepted') and created <
      now() - case when state='checking' then interval '2 minutes' else interval '1 day' end then 'unconfirmed' else state end) order by day desc)
      from wechat_delivery where owner_id=actor and day>=current_date-14),'[]'::jsonb));
end $$;
revoke all on function public.digest_wechat_step(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.digest_wechat_step(uuid,text,jsonb) to service_role;
