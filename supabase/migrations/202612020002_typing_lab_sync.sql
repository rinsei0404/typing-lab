begin;

-- Block old writers until the backfill and both tracking triggers are visible together.
lock table public.typing_lab_sessions, public.typing_lab_log_files in share row exclusive mode;

create function typing_lab_internal.cloud_play_key(source text) returns uuid
language plpgsql immutable strict set search_path = '' as $$
declare digest bytea;
begin
  if source ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return source::uuid; end if;
  digest := substring(sha256(convert_to('typing-lab-play-v1:' || source,'UTF8')) for 16);
  digest := set_byte(digest,6,(get_byte(digest,6) & 15) | 128);
  digest := set_byte(digest,8,(get_byte(digest,8) & 63) | 128);
  return encode(digest,'hex')::uuid;
end;
$$;

create sequence typing_lab_internal.sync_revision;
create table public.typing_lab_sync (
  user_id uuid not null references auth.users(id) on delete cascade,
  play_id uuid not null,
  source_key uuid,
  revision bigint not null default nextval('typing_lab_internal.sync_revision'),
  state text not null check (state in ('ready','deleting','deleted')),
  purge_local boolean not null default false,
  primary key (user_id,play_id)
);
create index typing_lab_sync_feed on public.typing_lab_sync(user_id,revision);
create index typing_lab_sync_deleted_source on public.typing_lab_sync(user_id,source_key)
  where state in ('deleting','deleted');
alter table public.typing_lab_sync enable row level security;
revoke all on public.typing_lab_sync from public, anon, authenticated, service_role;
grant select on public.typing_lab_sync to authenticated;
create policy own_read on public.typing_lab_sync for select to authenticated
  using (user_id = (select typing_lab_internal.owner()));

insert into public.typing_lab_sync(user_id,play_id,source_key,state)
select l.user_id,l.session_id,typing_lab_internal.cloud_play_key(s.source_id),l.state
from public.typing_lab_log_files l join public.typing_lab_sessions s on (s.user_id,s.id)=(l.user_id,l.session_id)
where l.state in ('ready','deleting');

create function typing_lab_internal.mark_sync(who uuid, play uuid, next_state text,
  purge boolean default false, canonical uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Acquire before nextval(), including writes that arrive through triggers.
  perform typing_lab_internal.lock_owner(who);
  insert into public.typing_lab_sync(user_id,play_id,source_key,state,purge_local) values (who,play,canonical,next_state,purge)
  on conflict(user_id,play_id) do update set state=excluded.state, revision=excluded.revision,
    source_key=coalesce(typing_lab_sync.source_key,excluded.source_key),
    purge_local=typing_lab_sync.purge_local or excluded.purge_local
  where typing_lab_sync.state is distinct from excluded.state or (excluded.purge_local and not typing_lab_sync.purge_local)
    or (typing_lab_sync.source_key is null and excluded.source_key is not null);
end;
$$;

create function typing_lab_internal.track_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare canonical uuid;
begin
  if new.state in ('ready','deleting') then
    perform typing_lab_internal.lock_owner(new.user_id);
    select typing_lab_internal.cloud_play_key(s.source_id) into canonical
    from public.typing_lab_sessions s where (s.user_id,s.id)=(new.user_id,new.session_id);
    if new.state='ready' and exists (
      select from public.typing_lab_sync c where c.user_id=new.user_id and c.state in ('deleting','deleted')
        and (c.play_id in (new.session_id,canonical) or c.source_key=canonical)
    ) then raise exception using errcode='55000', message='play permanently deleted'; end if;
    perform typing_lab_internal.mark_sync(new.user_id,new.session_id,new.state,false,canonical);
  end if;
  return new;
end;
$$;
create trigger typing_lab_track_sync after insert or update of state on public.typing_lab_log_files
  for each row execute function typing_lab_internal.track_log();

create function typing_lab_internal.remember_play_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select from auth.users where id=old.user_id) then
    perform typing_lab_internal.mark_sync(old.user_id,old.id,'deleted',false,typing_lab_internal.cloud_play_key(old.source_id));
  end if;
  return old;
end;
$$;
create trigger typing_lab_remember_delete before delete on public.typing_lab_sessions
  for each row execute function typing_lab_internal.remember_play_delete();

create function typing_lab_internal.reject_resurrection() returns trigger
language plpgsql security definer set search_path = '' as $$
declare canonical uuid := typing_lab_internal.cloud_play_key(new.session_data->>'id');
begin
  perform typing_lab_internal.lock_owner(new.user_id);
  if exists(select from public.typing_lab_sync c where c.user_id=new.user_id and c.state in ('deleting','deleted')
    and (c.play_id in (new.id,canonical) or c.source_key=canonical)) then
    raise exception using errcode='55000', message='play permanently deleted';
  end if;
  if new.id <> canonical then
    raise exception using errcode='22023', message='play ID does not match source';
  end if;
  return new;
end;
$$;
create trigger typing_lab_prevent_resurrection before insert on public.typing_lab_sessions
  for each row execute function typing_lab_internal.reject_resurrection();

create function public.typing_lab_sync_delete(p_id uuid, p_purge boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare who uuid := typing_lab_internal.require_owner(); reserved boolean;
begin
  if p_id is null then raise exception using errcode='22023', message='invalid play ID'; end if;
  perform typing_lab_internal.lock_owner(who);
  reserved := public.typing_lab_begin_delete(p_id);
  if reserved then
    perform typing_lab_internal.mark_sync(who,p_id,'deleting',coalesce(p_purge,false));
  else
    -- A queued upload may reach the server after the delete request.
    perform typing_lab_internal.mark_sync(who,p_id,'deleted',coalesce(p_purge,false),p_id);
  end if;
  return reserved;
end;
$$;

create function public.typing_lab_sync_changes(p_after bigint default 0) returns jsonb
language sql stable security definer set search_path = '' as $$
  with owner as (select typing_lab_internal.require_owner() as id)
  select jsonb_build_object('rows',coalesce((
    select jsonb_agg(q order by revision) from (
      select c.play_id as id,c.source_key,c.revision,c.state,(c.state='deleted' and c.purge_local) as purge_local,
        s.source_id,s.played_ms,s.mode,s.discipline,s.session_data->'status' as status,
        s.session_data->'score' as score,l.meta_sha256,l.raw_sha256,l.compressed_bytes,l.saved_at
      from public.typing_lab_sync c
      left join public.typing_lab_sessions s on (s.user_id,s.id)=(c.user_id,c.play_id) and c.state='ready'
      left join public.typing_lab_log_files l on (l.user_id,l.session_id)=(s.user_id,s.id)
      where c.user_id=owner.id and c.revision>greatest(0,p_after)
      order by c.revision limit 100
    ) q
  ), '[]'::jsonb),
  'consent',typing_lab_internal.can_save(owner.id),
  'ready',(select count(*) from public.typing_lab_log_files l where l.user_id=owner.id and l.state='ready'),
  'bytes',(select coalesce(sum(l.compressed_bytes),0) from public.typing_lab_log_files l where l.user_id=owner.id)
  ) from owner;
$$;

revoke execute on function typing_lab_internal.cloud_play_key(text),
  typing_lab_internal.mark_sync(uuid,uuid,text,boolean,uuid), typing_lab_internal.track_log(),
  typing_lab_internal.remember_play_delete(), typing_lab_internal.reject_resurrection() from public, anon, authenticated, service_role;
revoke execute on function public.typing_lab_sync_changes(bigint), public.typing_lab_sync_delete(uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.typing_lab_sync_changes(bigint), public.typing_lab_sync_delete(uuid,boolean) to authenticated;

commit;
