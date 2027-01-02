-- Keep expired observation IDs as tombstones so stale offline devices cannot recreate them.
create index if not exists idx_observations_deleted_at_expiry
  on public.observations(deleted_at) where deleted_at is not null;
create table if not exists public.observation_purge_tombstones (
  observation_id uuid primary key,
  project_id uuid not null,
  purged_at timestamptz not null default now()
);
create index if not exists idx_observation_purge_tombstones_project
  on public.observation_purge_tombstones(project_id, purged_at desc);
alter table public.observation_purge_tombstones enable row level security;
revoke all on public.observation_purge_tombstones from anon, authenticated;
grant all on public.observation_purge_tombstones to service_role;

create or replace function public.is_observation_purged(p_observation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.observation_purge_tombstones t
    where t.observation_id = p_observation_id
  );
$$;
revoke all on function public.is_observation_purged(uuid) from public;
grant execute on function public.is_observation_purged(uuid) to authenticated, service_role;

create or replace function public.list_purged_observations(p_project_ids uuid[] default null)
returns table(observation_id uuid, project_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select t.observation_id, t.project_id
  from public.observation_purge_tombstones t
  where (p_project_ids is null or t.project_id = any(p_project_ids))
    and public.is_project_member(t.project_id);
$$;
revoke all on function public.list_purged_observations(uuid[]) from public;
grant execute on function public.list_purged_observations(uuid[]) to authenticated, service_role;

create or replace function public.prevent_purged_observation_resurrection()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.observation_purge_tombstones t
    where t.observation_id = new.id
  ) then
    raise exception 'This observation has passed its retention period and was permanently deleted.'
      using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_purged_observation_resurrection() from public;
drop trigger if exists trg_prevent_purged_observation_resurrection on public.observations;
create trigger trg_prevent_purged_observation_resurrection
before insert or update on public.observations
for each row execute function public.prevent_purged_observation_resurrection();

-- The Edge Function validates a one-time generated token before using service-role
-- access to remove Storage objects and then the expired database rows.
create or replace function public.verify_observation_purge_token(p_token text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'log-together-observation-purge-token'
      and decrypted_secret = p_token
  );
$$;
revoke all on function public.verify_observation_purge_token(text) from public;
grant execute on function public.verify_observation_purge_token(text) to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'log-together-observation-purge-token') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'log-together-observation-purge-token',
      'Private token for the scheduled LOG TOGETHER 24-hour observation cleanup'
    );
  end if;
end;
$$;

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'log-together-observation-retention') then
    perform cron.schedule(
      'log-together-observation-retention',
      '* * * * *',
      $job$
        select net.http_post(
          url := 'https://yhysiackztpbvhlpfnuy.supabase.co/functions/v1/purge-expired-observations',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'apikey', 'sb_publishable_QLM4T5jQdIanYpD7ju3vrw_nm_zAZh5',
            'x-purge-token', (select decrypted_secret from vault.decrypted_secrets where name = 'log-together-observation-purge-token')
          ),
          body := '{}'::jsonb,
          timeout_milliseconds := 15000
        );
      $job$
    );
  end if;
end;
$$;
