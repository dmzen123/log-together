-- The client-visible tombstone RPCs are SECURITY INVOKER and rely on table RLS.
grant select on public.observation_purge_tombstones to authenticated;
drop policy if exists observation_purge_tombstones_read_member on public.observation_purge_tombstones;
create policy observation_purge_tombstones_read_member
  on public.observation_purge_tombstones
  for select to authenticated
  using (public.is_project_member(project_id));

create or replace function public.is_observation_purged(p_observation_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.observation_purge_tombstones t
    where t.observation_id = p_observation_id
  );
$$;
revoke all on function public.is_observation_purged(uuid) from public, anon, authenticated;
grant execute on function public.is_observation_purged(uuid) to authenticated, service_role;

create or replace function public.list_purged_observations(p_project_ids uuid[] default null)
returns table(observation_id uuid, project_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select t.observation_id, t.project_id
  from public.observation_purge_tombstones t
  where (p_project_ids is null or t.project_id = any(p_project_ids));
$$;
revoke all on function public.list_purged_observations(uuid[]) from public, anon, authenticated;
grant execute on function public.list_purged_observations(uuid[]) to authenticated, service_role;

-- These two functions are invoked only by the trigger and the scheduled service-role worker.
revoke all on function public.prevent_purged_observation_resurrection() from public, anon, authenticated;
revoke all on function public.verify_observation_purge_token(text) from public, anon, authenticated;
grant execute on function public.verify_observation_purge_token(text) to service_role;
