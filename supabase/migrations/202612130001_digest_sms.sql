-- Only the Edge Function can operate on these tables. Account deletion cascades.
create table if not exists public.digest_sms_binding (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  binding uuid not null, phone text not null
);
create table if not exists public.digest_sms_challenge (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  challenge uuid not null, phone text not null, proof text not null,
  expires timestamptz not null, attempts int not null default 0, verified boolean not null default false
);
create table if not exists public.digest_sms_requests (
  owner_id uuid not null references auth.users(id) on delete cascade,
  phone_key text not null, at timestamptz not null default now()
);
create index if not exists digest_sms_requests_phone on public.digest_sms_requests(phone_key,at);
create index if not exists digest_sms_requests_owner on public.digest_sms_requests(owner_id,at);
create table if not exists public.digest_sms_delivery (
  owner_id uuid not null references auth.users(id) on delete cascade,
  day date not null, binding uuid not null, ticket uuid not null,
  state text not null check(state in ('queued','checking','accepted','delivered','failed')),
  attempts int not null default 1, retry_at timestamptz, serial text, created timestamptz not null default now(), primary key(owner_id,day)
);
alter table public.digest_sms_binding enable row level security;
alter table public.digest_sms_challenge enable row level security;
alter table public.digest_sms_requests enable row level security;
alter table public.digest_sms_delivery enable row level security;
revoke all on public.digest_sms_binding,public.digest_sms_challenge,public.digest_sms_requests,public.digest_sms_delivery from public,anon,authenticated;
grant select,insert,update,delete on public.digest_sms_binding,public.digest_sms_challenge,public.digest_sms_requests,public.digest_sms_delivery to service_role;

-- Caller supplies the account from Auth.getUser, never from a client field.
create or replace function public.digest_sms_step(actor uuid, op text, args jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog,public as $$
declare
  b public.digest_sms_binding%rowtype;
  c public.digest_sms_challenge%rowtype;
  d public.digest_sms_delivery%rowtype;
  chosen date;
begin
  perform pg_advisory_xact_lock(hashtextextended(actor::text,0));
  select * into b from public.digest_sms_binding where owner_id=actor;
  if op='challenge' then
    perform pg_advisory_xact_lock(hashtextextended(args->>'phoneKey',1));
    delete from public.digest_sms_requests where at < now()-interval '1 day';
    delete from public.digest_sms_challenge where expires <= now();
    if exists(select 1 from public.digest_sms_requests where (owner_id=actor or phone_key=args->>'phoneKey') and at>now()-interval '60 seconds')
      or (select count(*) from public.digest_sms_requests where owner_id=actor)>=5
      or (select count(*) from public.digest_sms_requests where phone_key=args->>'phoneKey')>=5 then
      return '{"error":"sms_rate_limit"}';
    end if;
    insert into public.digest_sms_requests(owner_id,phone_key) values(actor,args->>'phoneKey');
    insert into public.digest_sms_challenge values(actor,(args->>'challenge')::uuid,args->>'phone',args->>'proof',now()+interval '5 minutes',0,false)
      on conflict(owner_id) do update set challenge=excluded.challenge,phone=excluded.phone,proof=excluded.proof,expires=excluded.expires,attempts=0,verified=false;
    return '{"ready":true}';
  elsif op='verify' then
    select * into c from public.digest_sms_challenge where owner_id=actor and challenge=(args->>'challenge')::uuid;
    if not found or c.expires<=now() or c.attempts>=5 then return '{"error":"sms_invalid_code"}'; end if;
    if c.proof<>args->>'proof' then
      update public.digest_sms_challenge set attempts=attempts+1 where owner_id=actor;
      return '{"error":"sms_invalid_code"}';
    end if;
    if c.verified then
      if b.binding=c.challenge then
        return jsonb_build_object('binding',b.binding,'masked',substr(b.phone,4,3)||'****'||right(b.phone,4));
      end if;
      return '{"error":"sms_invalid_code"}';
    end if;
    insert into public.digest_sms_binding values(actor,c.challenge,c.phone)
      on conflict(owner_id) do update set binding=excluded.binding,phone=excluded.phone;
    update public.digest_sms_challenge set verified=true where owner_id=actor;
    return jsonb_build_object('binding',c.challenge,'masked',substr(c.phone,4,3)||'****'||right(c.phone,4));
  elsif op='unlink' then
    delete from public.digest_sms_challenge where owner_id=actor and challenge=(args->>'binding')::uuid;
    delete from public.digest_sms_binding where owner_id=actor and binding=(args->>'binding')::uuid;
    return '{"removed":true}';
  elsif op in ('submit','receipt','record') then
    if b.binding is null or b.binding<>(args->>'binding')::uuid then return '{"state":"canceled"}'; end if;
    chosen := (args->>'day')::date;
    select * into d from public.digest_sms_delivery where owner_id=actor and day=chosen;
    if not found then
      if op<>'submit' then return '{"state":"expired"}'; end if;
      -- UTC +/- 1 day covers civil time zones. Two adjacent scheduled days can legitimately run only minutes apart.
      if abs(chosen-(now() at time zone 'UTC')::date)>1 then return '{"state":"expired"}'; end if;
      if (select count(*) from public.digest_sms_delivery where owner_id=actor and created>now()-interval '24 hours')>=2 then return '{"state":"failed"}'; end if;
      delete from public.digest_sms_delivery where owner_id=actor and created<now()-interval '15 days';
      insert into public.digest_sms_delivery(owner_id,day,binding,ticket,state)
        values(actor,chosen,b.binding,(args->>'ticket')::uuid,'checking') returning * into d;
      return jsonb_build_object('send',true,'phone',b.phone,'ticket',d.ticket);
    end if;
    if d.binding<>b.binding then return '{"state":"canceled"}'; end if;
    if op='submit' and d.state='queued' and d.retry_at<=now() then
      update public.digest_sms_delivery set ticket=(args->>'ticket')::uuid,state='checking',attempts=attempts+1 where owner_id=actor and day=chosen returning * into d;
      return jsonb_build_object('send',true,'phone',b.phone,'ticket',d.ticket);
    end if;
    if op='receipt' and d.state='queued' then return '{"state":"expired"}'; end if;
    if op='record' and d.ticket=(args->>'ticket')::uuid and (d.state='checking' or (d.state='accepted' and args->>'state' in ('delivered','failed'))) then
      update public.digest_sms_delivery set state=case when args->>'state'='queued' and d.attempts>=3 then 'failed' else args->>'state' end,retry_at=now()+interval '2 minutes',serial=coalesce(args->>'serial',serial)
        where owner_id=actor and day=chosen returning * into d;
    end if;
    return jsonb_build_object('state',d.state,'phone',b.phone,'ticket',d.ticket,'serial',d.serial,'created',d.created);
  end if;
  return '{"error":"sms_invalid_request"}';
end;
$$;
revoke all on function public.digest_sms_step(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.digest_sms_step(uuid,text,jsonb) to service_role;
