begin;

-- Opt in to table access for objects created by the SQL Editor role from now on.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;

create schema typing_lab_internal;
revoke all on schema typing_lab_internal from public, anon, authenticated, service_role;
grant usage on schema typing_lab_internal to authenticated;

create function typing_lab_internal.owner() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from auth.users where id = (select auth.uid()) and email_confirmed_at is not null;
$$;

create table public.typing_lab_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40 and display_name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.typing_lab_consents (
  user_id uuid not null references auth.users(id) on delete cascade,
  purpose text not null check (purpose in ('cloud_save', 'research')),
  version integer not null check (version > 0),
  enabled boolean not null check (purpose <> 'research' or not enabled),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, purpose, version)
);

create table public.typing_lab_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  session_data jsonb not null check (jsonb_typeof(session_data) = 'object'),
  played_ms bigint generated always as ((session_data->>'date')::bigint) stored not null check (played_ms between 0 and 253402300799999),
  mode text generated always as (session_data->>'mode') stored not null check (mode in ('competition', 'custom', 'practice')),
  discipline text generated always as (session_data->>'discipline') stored,
  source_id text generated always as (session_data->>'id') stored not null check (char_length(source_id) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  unique (user_id, source_id),
  check (coalesce((session_data->>'status') in ('complete','interrupted'), false)),
  check (coalesce(char_length(session_data->>'gameVersion') between 1 and 64, false)),
  check (coalesce(char_length(session_data->>'romanVersion') between 1 and 32, false)),
  check (case when mode = 'competition' then coalesce(discipline in ('words','simple','short','long') and
    char_length(session_data->>'competitionVersion') between 1 and 32, false) else discipline is null end),
  check (case when mode = 'practice' then session_data->'score' is not distinct from 'null'::jsonb and
    session_data->'scoreVersion' is not distinct from 'null'::jsonb else coalesce(char_length(session_data->>'scoreVersion') between 1 and 32, false) end)
);
create index typing_lab_sessions_history on public.typing_lab_sessions (user_id, played_ms desc, id desc);
create index typing_lab_sessions_cohort on public.typing_lab_sessions (user_id, mode, discipline,
  (session_data->>'competitionVersion'), (session_data->>'scoreVersion'), played_ms desc);

create table public.typing_lab_problems (
  user_id uuid not null references auth.users(id) on delete cascade,
  problem_key text not null check (problem_key ~ '^[0-9a-f]{64}$'),
  word_data jsonb not null check (jsonb_typeof(word_data) = 'object'),
  version text generated always as (word_data->>'version') stored not null check (char_length(version) between 1 and 80),
  primary key (user_id, problem_key),
  check (coalesce(char_length(word_data->>'id') between 1 and 4096, false)),
  check (coalesce(char_length(word_data->>'text') between 1 and 240, false)),
  check (coalesce(char_length(word_data->>'reading') between 1 and 160, false)),
  check (coalesce((word_data->>'min')::int between 1 and 2000, false))
);

create table public.typing_lab_word_results (
  user_id uuid not null,
  session_id uuid not null,
  result_order integer not null check (result_order between 0 and 999),
  problem_key text not null,
  result_data jsonb not null check (jsonb_typeof(result_data) = 'object'),
  primary key (user_id, session_id, result_order),
  unique (user_id, session_id, problem_key),
  foreign key (user_id, session_id) references public.typing_lab_sessions(user_id, id) on delete cascade,
  foreign key (user_id, problem_key) references public.typing_lab_problems(user_id, problem_key)
);
create index typing_lab_word_results_problem on public.typing_lab_word_results (user_id, problem_key);

create table public.typing_lab_log_files (
  user_id uuid not null,
  session_id uuid not null,
  format_version integer not null check (format_version = 1),
  raw_bytes integer not null check (raw_bytes between 1 and 25165824),
  compressed_bytes integer check (compressed_bytes between 1 and 2097152),
  event_count integer not null check (event_count between 0 and 50000),
  raw_sha256 text not null check (raw_sha256 ~ '^[0-9a-f]{64}$'),
  meta_sha256 text not null check (meta_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'pending' check (state in ('pending', 'ready', 'deleting')),
  saved_at timestamptz,
  primary key (user_id, session_id),
  foreign key (user_id, session_id) references public.typing_lab_sessions(user_id, id) on delete cascade,
  check (state <> 'ready' or (compressed_bytes is not null and saved_at is not null))
);

do $$
declare t text;
begin
  foreach t in array array['typing_lab_profiles','typing_lab_consents','typing_lab_sessions','typing_lab_problems','typing_lab_word_results','typing_lab_log_files'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy own_read on public.%I for select to authenticated using (user_id = (select typing_lab_internal.owner()))', t);
  end loop;
end;
$$;

create function typing_lab_internal.require_owner() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare who uuid := typing_lab_internal.owner();
begin
  if who is null then raise exception using errcode = '42501', message = 'confirmed account required'; end if;
  return who;
end;
$$;

create function typing_lab_internal.lock_owner(who uuid) returns void
language sql volatile security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('typing-lab:' || who::text, 0));
$$;

create function typing_lab_internal.can_save(who uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.typing_lab_consents where user_id = who and purpose = 'cloud_save' and version = 1 and enabled);
$$;

create function public.typing_lab_set_profile(p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare who uuid := typing_lab_internal.require_owner();
begin
  insert into public.typing_lab_profiles(user_id, display_name) values (who, btrim(p_name))
  on conflict (user_id) do update set display_name = excluded.display_name, updated_at = now();
end;
$$;

create function public.typing_lab_cloud_consent(p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare who uuid := typing_lab_internal.require_owner();
begin
  perform typing_lab_internal.lock_owner(who);
  insert into public.typing_lab_consents(user_id, purpose, version, enabled) values (who, 'cloud_save', 1, p_enabled)
  on conflict (user_id, purpose, version) do update set enabled = excluded.enabled, updated_at = now();
end;
$$;

create function public.typing_lab_prepare_play(p_id uuid, p_session jsonb, p_words jsonb, p_results jsonb, p_manifest jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  who uuid := typing_lab_internal.require_owner();
  existing public.typing_lab_log_files%rowtype;
  word jsonb;
  result jsonb;
  pk text;
  pos integer := 0;
  known jsonb;
  object_id text;
begin
  perform typing_lab_internal.lock_owner(who);
  if not typing_lab_internal.can_save(who) then raise exception using errcode = '42501', message = 'cloud consent required'; end if;
  select * into existing from public.typing_lab_log_files where user_id = who and session_id = p_id;
  if found then
    if existing.state = 'deleting' then raise exception using errcode = '55000', message = 'deletion pending'; end if;
    if existing.raw_sha256 is distinct from p_manifest->>'raw_sha256' or existing.meta_sha256 is distinct from p_manifest->>'meta_sha256' then
      raise exception using errcode = '23505', message = 'play content differs';
    end if;
    return existing.state;
  end if;

  if p_id is null or jsonb_typeof(p_session) is distinct from 'object'
     or p_session ?| array['user_id','userId','owner_id']
     or jsonb_typeof(p_words) is distinct from 'array' or jsonb_typeof(p_results) is distinct from 'array'
     or jsonb_typeof(p_manifest) is distinct from 'object' or jsonb_array_length(p_words) <> jsonb_array_length(p_results)
     or jsonb_array_length(p_results) > 1000 or octet_length(p_session::text) > 32768
     or octet_length(p_words::text) + octet_length(p_results::text) > 2097152 or octet_length(p_manifest::text) > 2048 then
    raise exception using errcode = '22023', message = 'invalid play metadata';
  end if;

  insert into public.typing_lab_sessions(user_id, id, session_data) values (who, p_id, p_session);
  for result in select value from jsonb_array_elements(p_results) loop
    if jsonb_typeof(result) is distinct from 'object' or (result->>'order')::integer is distinct from pos or
      result ?| array['user_id','userId','owner_id'] or
      result->>'sessionId' is distinct from p_session->>'id' then
      raise exception using errcode = '22023', message = 'invalid result order';
    end if;
    word := p_words->pos;
    object_id := word->>'id';
    if jsonb_typeof(word) is distinct from 'object' or object_id is null or (result->>'wordId') is distinct from object_id or
      word ?| array['user_id','userId','owner_id'] or
      (result->>'n')::integer is distinct from (word->>'min')::integer then
      raise exception using errcode = '22023', message = 'invalid problem reference';
    end if;
    pk := encode(sha256(convert_to(object_id, 'UTF8')), 'hex');
    insert into public.typing_lab_problems(user_id, problem_key, word_data) values (who, pk, word)
    on conflict (user_id, problem_key) do nothing;
    select word_data into known from public.typing_lab_problems where user_id = who and problem_key = pk;
    if known is distinct from word then raise exception using errcode = '23505', message = 'problem content differs'; end if;
    insert into public.typing_lab_word_results(user_id, session_id, result_order, problem_key, result_data)
    values (who, p_id, pos, pk, result - 'sessionId' - 'wordId' - 'order');
    pos := pos + 1;
  end loop;
  insert into public.typing_lab_log_files(user_id, session_id, format_version, raw_bytes, event_count, raw_sha256, meta_sha256)
  values (who, p_id, (p_manifest->>'format_version')::integer, (p_manifest->>'raw_bytes')::integer,
    (p_manifest->>'event_count')::integer, p_manifest->>'raw_sha256', p_manifest->>'meta_sha256');
  return 'pending';
end;
$$;

create function typing_lab_internal.object_path(who uuid, play uuid) returns text
language sql immutable set search_path = '' as $$
  select who::text || '/' || play::text || '.json.gz';
$$;

create function public.typing_lab_finish_play(p_id uuid, p_compressed_bytes integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  who uuid := typing_lab_internal.require_owner();
  current_state text;
  actual_size bigint;
begin
  perform typing_lab_internal.lock_owner(who);
  if not typing_lab_internal.can_save(who) then raise exception using errcode = '42501', message = 'cloud consent required'; end if;
  select state into current_state from public.typing_lab_log_files where user_id = who and session_id = p_id for update;
  if current_state is null or current_state = 'deleting' then raise exception using errcode = '55000', message = 'play unavailable'; end if;
  select case when metadata->>'size' ~ '^[0-9]{1,12}$' then (metadata->>'size')::bigint end
  into actual_size from storage.objects where bucket_id = 'typing-lab-logs' and name = typing_lab_internal.object_path(who,p_id)
    and owner_id = who::text and metadata->>'mimetype' = 'application/gzip';
  if actual_size is null or actual_size not between 1 and 2097152 or actual_size is distinct from p_compressed_bytes::bigint then
    raise exception using errcode = '55000', message = 'log object unavailable or size mismatch';
  end if;
  update public.typing_lab_log_files set state = 'ready', compressed_bytes = actual_size, saved_at = coalesce(saved_at, now())
  where user_id = who and session_id = p_id;
end;
$$;

create function public.typing_lab_list_plays(p_offset integer default 0) returns jsonb
language sql stable security definer set search_path = '' as $$
  with owner as (select typing_lab_internal.require_owner() as id)
  select jsonb_build_object('rows', coalesce((select jsonb_agg(q order by played_ms desc, id desc) from (
    select s.id, s.source_id, s.played_ms, s.mode, s.discipline, s.session_data->'status' as status,
      s.session_data->'score' as score, l.state, l.saved_at
    from public.typing_lab_sessions s join public.typing_lab_log_files l on (l.user_id,l.session_id) = (s.user_id,s.id)
    where s.user_id = owner.id order by s.played_ms desc, s.id desc limit 25 offset greatest(0, p_offset)
  ) q), '[]'::jsonb),
  'total', (select count(*) from public.typing_lab_sessions where user_id = owner.id),
  'saved', (select count(*) from public.typing_lab_log_files where user_id = owner.id and state = 'ready'),
  'last_saved', (select max(saved_at) from public.typing_lab_log_files where user_id = owner.id and state = 'ready'),
  'cloud_enabled', typing_lab_internal.can_save(owner.id),
  'display_name', (select display_name from public.typing_lab_profiles where user_id = owner.id)) from owner;
$$;

create function public.typing_lab_get_play(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('session',s.session_data,
    'manifest', to_jsonb(l) - 'user_id' - 'session_id' - 'state' - 'saved_at',
    'words', coalesce(d.words,'[]'::jsonb), 'results', coalesce(d.results,'[]'::jsonb))
  from public.typing_lab_sessions s
  join public.typing_lab_log_files l on (l.user_id,l.session_id) = (s.user_id,s.id)
  cross join lateral (
    select jsonb_agg(p.word_data order by r.result_order) as words,
      jsonb_agg(r.result_data || jsonb_build_object('sessionId',s.source_id,'wordId',p.word_data->>'id','order',r.result_order)
        order by r.result_order) as results
    from public.typing_lab_word_results r join public.typing_lab_problems p using (user_id,problem_key)
    where r.user_id = s.user_id and r.session_id = s.id
  ) d
  where s.user_id = (select typing_lab_internal.require_owner()) and s.id = p_id and l.state = 'ready';
$$;

create function public.typing_lab_begin_delete(p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare who uuid := typing_lab_internal.require_owner();
begin
  perform typing_lab_internal.lock_owner(who);
  update public.typing_lab_log_files set state = 'deleting' where user_id = who and session_id = p_id;
  return found;
end;
$$;

create function public.typing_lab_finish_delete(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  who uuid := typing_lab_internal.require_owner();
  candidates text[];
  current_state text;
begin
  perform typing_lab_internal.lock_owner(who);
  select state into current_state from public.typing_lab_log_files where user_id = who and session_id = p_id for update;
  if current_state is null then return; end if;
  if current_state <> 'deleting' or exists (select 1 from storage.objects where bucket_id = 'typing-lab-logs'
    and name = typing_lab_internal.object_path(who,p_id)) then raise exception using errcode = '55000', message = 'log deletion incomplete'; end if;
  select array_agg(problem_key) into candidates from public.typing_lab_word_results where user_id = who and session_id = p_id;
  delete from public.typing_lab_sessions where user_id = who and id = p_id;
  delete from public.typing_lab_problems p where p.user_id = who and p.problem_key = any(candidates) and
    not exists (select 1 from public.typing_lab_word_results r where r.user_id = who and r.problem_key = p.problem_key);
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('typing-lab-logs','typing-lab-logs',false,2097152,array['application/gzip'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create function typing_lab_internal.storage_access(p_name text, action text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  who uuid := typing_lab_internal.owner();
  play uuid;
  current_state text;
begin
  if who is null or split_part(p_name,'/',1) <> who::text or p_name !~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]json[.]gz$' then return false; end if;
  play := left(split_part(p_name,'/',2),36)::uuid;
  if action = 'upload' then
    perform typing_lab_internal.lock_owner(who);
    select state into current_state from public.typing_lab_log_files where user_id = who and session_id = play for share;
    return coalesce(current_state = 'pending' and typing_lab_internal.can_save(who), false);
  end if;
  select state into current_state from public.typing_lab_log_files where user_id = who and session_id = play;
  return case when action = 'read' then current_state is not null when action = 'delete' then coalesce(current_state = 'deleting', false) else false end;
end;
$$;

-- Restrictive guards keep pre-existing permissive policies from opening this bucket.
create policy typing_lab_anon_guard on storage.objects as restrictive for all to anon
  using (bucket_id <> 'typing-lab-logs') with check (bucket_id <> 'typing-lab-logs');
create policy typing_lab_read_guard on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'typing-lab-logs' or (owner_id = (select auth.uid()::text) and typing_lab_internal.storage_access(name,'read')));
create policy typing_lab_insert_guard on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'typing-lab-logs' or (owner_id = (select auth.uid()::text) and typing_lab_internal.storage_access(name,'upload')));
create policy typing_lab_delete_guard on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'typing-lab-logs' or (owner_id = (select auth.uid()::text) and typing_lab_internal.storage_access(name,'delete')));
create policy typing_lab_update_guard on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'typing-lab-logs') with check (bucket_id <> 'typing-lab-logs');
create policy typing_lab_read on storage.objects for select to authenticated using (bucket_id = 'typing-lab-logs');
create policy typing_lab_insert on storage.objects for insert to authenticated with check (bucket_id = 'typing-lab-logs');
create policy typing_lab_delete on storage.objects for delete to authenticated using (bucket_id = 'typing-lab-logs');

revoke execute on all functions in schema typing_lab_internal from public, anon, authenticated, service_role;
grant execute on function typing_lab_internal.owner(), typing_lab_internal.storage_access(text,text) to authenticated;
revoke execute on function public.typing_lab_set_profile(text), public.typing_lab_cloud_consent(boolean),
  public.typing_lab_prepare_play(uuid,jsonb,jsonb,jsonb,jsonb), public.typing_lab_finish_play(uuid,integer),
  public.typing_lab_list_plays(integer), public.typing_lab_get_play(uuid), public.typing_lab_begin_delete(uuid),
  public.typing_lab_finish_delete(uuid) from public, anon, authenticated, service_role;
grant execute on function public.typing_lab_set_profile(text), public.typing_lab_cloud_consent(boolean),
  public.typing_lab_prepare_play(uuid,jsonb,jsonb,jsonb,jsonb), public.typing_lab_finish_play(uuid,integer),
  public.typing_lab_list_plays(integer), public.typing_lab_get_play(uuid), public.typing_lab_begin_delete(uuid),
  public.typing_lab_finish_delete(uuid) to authenticated;

commit;
