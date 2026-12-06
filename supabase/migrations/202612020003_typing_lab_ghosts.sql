begin;

create table public.typing_lab_ghost_shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  play_id uuid not null,
  code text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{12}$'),
  summary jsonb not null,
  payload jsonb check (octet_length(payload::text) <= 262144),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (user_id,play_id) references public.typing_lab_sessions(user_id,id) on delete cascade
);
create index typing_lab_ghost_shares_owner on public.typing_lab_ghost_shares(user_id,play_id);
create table public.typing_lab_ghost_rate (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('read','issue')),
  since timestamptz not null,
  hits integer not null,
  primary key (user_id,action)
);
alter table public.typing_lab_ghost_shares enable row level security;
alter table public.typing_lab_ghost_rate enable row level security;
revoke all on public.typing_lab_ghost_shares, public.typing_lab_ghost_rate from public, anon, authenticated, service_role;

create function typing_lab_internal.ghost_rate(who uuid, operation text, duration interval, allowed int) returns boolean
language plpgsql security definer set search_path='' as $$
declare at_time timestamptz := clock_timestamp(); used int;
begin
  insert into public.typing_lab_ghost_rate(user_id,action,since,hits) values(who,operation,at_time,1)
  on conflict(user_id,action) do update
  set since=case when typing_lab_ghost_rate.since<=at_time-duration then at_time else typing_lab_ghost_rate.since end,
      hits=case when typing_lab_ghost_rate.since<=at_time-duration then 1 else least(typing_lab_ghost_rate.hits+1,allowed+1) end
  returning hits into used;
  return used<=allowed;
end;
$$;

create function typing_lab_internal.ghost_code() returns text
language sql volatile set search_path='' as $$
  with bytes as (select sha256(uuid_send(gen_random_uuid())) as entropy)
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',1+(get_byte(entropy,i)&31),1),'' order by i)
  from bytes cross join generate_series(0,11) as g(i);
$$;

create function typing_lab_internal.ghost_number(value jsonb) returns double precision
language plpgsql immutable set search_path='' as $$
begin
  if jsonb_typeof(value) is distinct from 'number' then
    raise exception using errcode='22023', message='invalid ghost timing';
  end if;
  return value::text::double precision;
end;
$$;

create function typing_lab_internal.ghost_issue(who uuid, p_id uuid, p_raw_sha text, p_ttl text, p_timings jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  meta jsonb; mode_name text; created_ms bigint; expected int; start_at double precision;
  elapsed double precision; first_ms double precision; last_ms double precision; display_ms double precision;
  first_point double precision; first_miss double precision; stamp double precision; previous double precision;
  prior_end double precision := 0; units int; pos double precision; previous_pos double precision;
  k int; m int; total_m int := 0; event_count int := 0; used int := 0;
  row record; timings jsonb; point jsonb; words jsonb := '[]'::jsonb;
  data jsonb; info jsonb; expiry timestamptz; share_id uuid := gen_random_uuid(); code_value text; owner_name text;
begin
  if p_ttl is null or p_ttl not in ('1d','7d','30d','forever') or jsonb_typeof(p_timings) is distinct from 'array' or
     octet_length(p_timings::text)>262144 then
    return jsonb_build_object('error','invalid-issue');
  end if;
  select s.session_data,s.discipline,s.played_ms into meta,mode_name,created_ms
  from public.typing_lab_sessions s join public.typing_lab_log_files l on (l.user_id,l.session_id)=(s.user_id,s.id)
  where s.user_id=who and s.id=p_id and s.mode='competition' and s.session_data->>'status'='complete'
    and s.session_data->>'competitionVersion'='1' and s.session_data->>'scoreVersion'='2'
    and s.session_data->>'romanVersion'='1' and l.state='ready' and l.raw_sha256=p_raw_sha
    and jsonb_array_length(s.session_data->'sources')=1 and s.session_data->'sources'->0->'standard'='true'::jsonb;
  if not found then return jsonb_build_object('error','source-unavailable'); end if;
  expected := case mode_name when 'words' then 30 when 'simple' then 15 when 'short' then 10 when 'long' then 2 end;
  start_at := typing_lab_internal.ghost_number(meta->'start');
  elapsed := typing_lab_internal.ghost_number(meta->'elapsed');
  if expected is null or jsonb_array_length(p_timings)<>expected or elapsed<=0 or elapsed>604800000
     or typing_lab_internal.ghost_number(meta->'score')<0 or typing_lab_internal.ghost_number(meta->'anwpm')<0
     or typing_lab_internal.ghost_number(meta->'nwpm')<0 or typing_lab_internal.ghost_number(meta->'nAccuracy') not between 0 and 1
     or meta->'goal' is distinct from jsonb_build_object('unit','questions','value',expected) then
    raise exception using errcode='22023', message='invalid ghost source';
  end if;
  update public.typing_lab_ghost_shares set payload=null
    where user_id=who and payload is not null and expires_at<=clock_timestamp();
  if (select count(*) from public.typing_lab_ghost_shares where user_id=who and payload is not null)>=16 then
    return jsonb_build_object('error','share-limit');
  end if;
  expiry := case p_ttl when '1d' then now()+interval '24 hours' when '7d' then now()+interval '168 hours'
    when '30d' then now()+interval '720 hours' else null end;

  for row in
    select r.result_order,r.result_data as w,p.word_data as problem
    from public.typing_lab_word_results r join public.typing_lab_problems p
      on (p.user_id,p.problem_key)=(r.user_id,r.problem_key)
    where r.user_id=who and r.session_id=p_id order by r.result_order
  loop
    timings := p_timings->used;
    units := char_length(row.problem->>'reading');
    k := (row.w->>'k')::integer; m := (row.w->>'m')::integer;
    display_ms := typing_lab_internal.ghost_number(row.w->'displayAt')-start_at;
    first_ms := typing_lab_internal.ghost_number(row.w->'firstAttemptAt')-start_at;
    last_ms := typing_lab_internal.ghost_number(row.w->'lastCorrectAt')-start_at;
    if used>=expected or row.result_order<>used or row.w->'complete' is distinct from 'true'::jsonb or
       row.problem->>'questionMode' is distinct from mode_name or units not between 1 and 160 or
       display_ms<prior_end or (used=0 and display_ms<>0) or first_ms<display_ms or last_ms<first_ms or last_ms>elapsed or
       jsonb_typeof(timings) is distinct from 'object' or (timings-'progress'-'misses')<>'{}'::jsonb or
       jsonb_typeof(timings->'progress') is distinct from 'array' or jsonb_typeof(timings->'misses') is distinct from 'array' or
       k is null or k<coalesce((row.problem->>'min')::int,1) or m is null or m<0 or
       jsonb_array_length(timings->'progress')<>k or jsonb_array_length(timings->'misses')<>m then
      raise exception using errcode='22023', message='invalid ghost timing';
    end if;
    event_count := event_count+k+m;
    if event_count>50000 then raise exception using errcode='22023', message='invalid ghost timing'; end if;

    previous := first_ms; previous_pos := 0; first_point := null;
    for point in select value from jsonb_array_elements(timings->'progress') loop
      if jsonb_typeof(point) is distinct from 'array' or jsonb_array_length(point)<>2 then
        raise exception using errcode='22023', message='invalid ghost timing';
      end if;
      stamp := typing_lab_internal.ghost_number(point->0);
      pos := typing_lab_internal.ghost_number(point->1);
      if stamp<previous or stamp>last_ms or pos<previous_pos or pos>units or trunc(pos)<>pos then
        raise exception using errcode='22023', message='invalid ghost timing';
      end if;
      first_point := coalesce(first_point,stamp);
      previous := stamp; previous_pos := pos;
    end loop;
    if previous<>last_ms or previous_pos<>units then
      raise exception using errcode='22023', message='invalid ghost timing';
    end if;

    previous := first_ms; first_miss := null;
    for point in select value from jsonb_array_elements(timings->'misses') loop
      stamp := typing_lab_internal.ghost_number(point);
      if stamp<previous or stamp>last_ms then raise exception using errcode='22023', message='invalid ghost timing'; end if;
      first_miss := coalesce(first_miss,stamp);
      previous := stamp;
    end loop;
    if least(first_point,first_miss) is distinct from first_ms then
      raise exception using errcode='22023', message='invalid ghost timing';
    end if;

    words := words || jsonb_build_array(jsonb_build_object(
      'text',row.problem->'text','reading',row.problem->'reading','version',row.problem->'version','min',row.problem->'min',
      'units',units,'k',k,'m',m,'displayAt',display_ms,'firstAttemptAt',first_ms,'lastCorrectAt',last_ms,
      'progress',timings->'progress','misses',timings->'misses'));
    total_m := total_m+m; used := used+1; prior_end := last_ms;
  end loop;
  if used<>expected or prior_end<>elapsed or total_m is distinct from (meta->>'m')::int then
    raise exception using errcode='22023', message='invalid ghost source';
  end if;
  select display_name into owner_name from public.typing_lab_profiles where user_id=who;
  data := jsonb_build_object('version',1,'discipline',mode_name,'date',created_ms,'elapsed',elapsed,'score',meta->'score',
    'anwpm',meta->'anwpm','nwpm',meta->'nwpm','nAccuracy',meta->'nAccuracy','m',total_m,'words',words);
  if octet_length(data::text)>262144 then return jsonb_build_object('error','too-large'); end if;
  info := jsonb_build_object('id',share_id,'name',coalesce(owner_name,'タイピングプレーヤー'),'expiresAt',expiry,
    'discipline',mode_name,'date',created_ms,'score',meta->'score','anwpm',meta->'anwpm',
    'nAccuracy',meta->'nAccuracy','count',expected);
  for attempt in 1..5 loop
    code_value := typing_lab_internal.ghost_code();
    insert into public.typing_lab_ghost_shares(id,user_id,play_id,code,summary,payload,expires_at)
      values(share_id,who,p_id,code_value,info,data,expiry) on conflict(code) do nothing;
    if found then return jsonb_build_object('code',code_value,'summary',info); end if;
  end loop;
  return jsonb_build_object('error','retry');
end;
$$;

create function public.typing_lab_ghost_issue(p_id uuid, p_raw_sha text, p_ttl text, p_timings jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare who uuid := typing_lab_internal.require_owner();
begin
  perform typing_lab_internal.lock_owner(who);
  if not typing_lab_internal.ghost_rate(who,'issue',interval '24 hours',32) then
    return jsonb_build_object('error','limited');
  end if;
  -- A validation failure rolls back only the inner block, leaving the attempt charged.
  begin
    return typing_lab_internal.ghost_issue(who,p_id,p_raw_sha,p_ttl,p_timings);
  exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
    return jsonb_build_object('error','invalid-issue');
  end;
end;
$$;

create function public.typing_lab_ghost_fetch(p_code text, p_download boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare who uuid := typing_lab_internal.require_owner(); lookup text; packet jsonb;
begin
  if not typing_lab_internal.ghost_rate(who,'read',interval '1 minute',60) then
    return jsonb_build_object('error','limited');
  end if;
  if p_code is null or length(p_code)>64 then return jsonb_build_object('error','unavailable'); end if;
  lookup := upper(replace(btrim(p_code,E' \t\r\n'),'-',''));
  if lookup !~ '^[A-HJ-NP-Z2-9]{12}$' then return jsonb_build_object('error','unavailable'); end if;
  select case when p_download then jsonb_build_object('summary',g.summary,'data',g.payload)
    else jsonb_build_object('summary',g.summary) end into packet
  from public.typing_lab_ghost_shares g join public.typing_lab_log_files l
    on (l.user_id,l.session_id)=(g.user_id,g.play_id)
  where g.code=lookup and g.revoked_at is null and g.payload is not null and l.state='ready'
    and (g.expires_at is null or g.expires_at>clock_timestamp());
  return coalesce(packet,jsonb_build_object('error','unavailable'));
end;
$$;

create function public.typing_lab_ghost_list() returns jsonb
language plpgsql security definer set search_path='' as $$
declare who uuid := typing_lab_internal.require_owner();
begin
  perform typing_lab_internal.lock_owner(who);
  update public.typing_lab_ghost_shares set payload=null
    where user_id=who and payload is not null and expires_at<=clock_timestamp();
  return (select coalesce(jsonb_agg(jsonb_build_object('code',g.code,'summary',g.summary) order by g.created_at desc),'[]'::jsonb)
    from public.typing_lab_ghost_shares g join public.typing_lab_log_files l
      on (l.user_id,l.session_id)=(g.user_id,g.play_id)
    where g.user_id=who and g.payload is not null and g.revoked_at is null and l.state='ready'
      and (g.expires_at is null or g.expires_at>clock_timestamp()));
end;
$$;

create function public.typing_lab_ghost_revoke(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare who uuid := typing_lab_internal.require_owner();
begin
  perform typing_lab_internal.lock_owner(who);
  update public.typing_lab_ghost_shares set revoked_at=now(),payload=null
    where id=p_id and user_id=who and revoked_at is null;
end;
$$;

revoke execute on function typing_lab_internal.ghost_rate(uuid,text,interval,int), typing_lab_internal.ghost_code(),
  typing_lab_internal.ghost_number(jsonb), typing_lab_internal.ghost_issue(uuid,uuid,text,text,jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.typing_lab_ghost_issue(uuid,text,text,jsonb), public.typing_lab_ghost_fetch(text,boolean),
  public.typing_lab_ghost_list(), public.typing_lab_ghost_revoke(uuid) from public, anon, authenticated, service_role;
grant execute on function public.typing_lab_ghost_issue(uuid,text,text,jsonb), public.typing_lab_ghost_fetch(text,boolean),
  public.typing_lab_ghost_list(), public.typing_lab_ghost_revoke(uuid) to authenticated;

commit;
