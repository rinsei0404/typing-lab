begin;
set local lock_timeout = '5s';

with purged as (
  update public.typing_lab_ghost_shares
  set payload = null
  where payload is not null and expires_at <= now()
  returning 1
)
select count(*)::int as purged_payloads from purged;

commit;
