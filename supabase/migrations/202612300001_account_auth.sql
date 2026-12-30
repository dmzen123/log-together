-- LOG TOGETHER account foundation.
-- Apply only to the dedicated LOG TOGETHER Supabase project.
-- Account names are case-insensitive. Authentication uses a private synthetic
-- email address so users sign in with account name + password, not email.

create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  account_name text not null,
  account_name_normalized text generated always as (lower(btrim(account_name))) stored,
  nickname text not null,
  role text not null default 'member'
    check (role in ('member', 'regional_admin', 'system_admin')),
  approval_status text not null default 'approved'
    check (approval_status in ('pending', 'approved', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_profiles_account_name_not_blank check (length(btrim(account_name)) > 0),
  constraint user_profiles_nickname_not_blank check (length(btrim(nickname)) > 0),
  constraint user_profiles_account_name_unique unique (account_name_normalized)
);

create table if not exists public.user_mobile_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  device_id text not null,
  claimed_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists idx_user_profiles_role_status
  on public.user_profiles(role, approval_status);

create or replace function public.is_system_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_profiles
    where user_id = auth.uid()
      and role = 'system_admin'
      and approval_status = 'approved'
  );
$$;

create or replace function public.claim_mobile_session(p_device_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_existing_device text;
begin
  if v_user_id is null or p_device_id is null or length(p_device_id) < 16 then
    return false;
  end if;

  select device_id into v_existing_device
  from public.user_mobile_sessions
  where user_id = v_user_id
  for update;

  if v_existing_device is null then
    insert into public.user_mobile_sessions(user_id, device_id)
    values (v_user_id, p_device_id)
    on conflict (user_id) do nothing;
    select device_id into v_existing_device
    from public.user_mobile_sessions where user_id = v_user_id;
  end if;

  if v_existing_device <> p_device_id then
    return false;
  end if;

  update public.user_mobile_sessions
  set last_seen_at = now()
  where user_id = v_user_id and device_id = p_device_id;
  return true;
end;
$$;

create or replace function public.release_mobile_session()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.user_mobile_sessions where user_id = auth.uid();
$$;

-- Server-only revocation of all refresh sessions for an account.
-- The Edge Function verifies the calling system administrator before invoking it.
create or replace function public.revoke_user_auth_sessions(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  delete from auth.sessions where user_id = p_user_id;
end;
$$;

alter table public.user_profiles enable row level security;
alter table public.user_mobile_sessions enable row level security;

drop policy if exists "profile read self or system admin" on public.user_profiles;
create policy "profile read self or system admin"
on public.user_profiles for select to authenticated
using (user_id = auth.uid() or public.is_system_admin());

create or replace function public.guard_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_system_admin() then
    if new.user_id <> old.user_id
      or new.account_name <> old.account_name
      or new.role <> old.role
      or new.approval_status <> old.approval_status then
      raise exception 'Only a system administrator can change account identity, role, or status';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists guard_user_profile_privileges on public.user_profiles;
create trigger guard_user_profile_privileges
before update on public.user_profiles
for each row execute function public.guard_profile_privileges();

drop policy if exists "profile update self nickname only" on public.user_profiles;
create policy "profile update self nickname only"
on public.user_profiles for update to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

revoke insert, update, delete on public.user_profiles from anon, authenticated;
grant select on public.user_profiles to authenticated;
grant update(nickname) on public.user_profiles to authenticated;

drop policy if exists "system admin manage profiles" on public.user_profiles;
create policy "system admin manage profiles"
on public.user_profiles for all to authenticated
using (public.is_system_admin())
with check (public.is_system_admin());

drop policy if exists "mobile session self read" on public.user_mobile_sessions;
create policy "mobile session self read"
on public.user_mobile_sessions for select to authenticated
using (user_id = auth.uid());

revoke all on function public.claim_mobile_session(text) from public;
grant execute on function public.claim_mobile_session(text) to authenticated;
revoke all on function public.release_mobile_session() from public;
grant execute on function public.release_mobile_session() to authenticated;
revoke all on function public.revoke_user_auth_sessions(uuid) from public, anon, authenticated;
grant execute on function public.revoke_user_auth_sessions(uuid) to service_role;
revoke all on function public.is_system_admin() from public;
grant execute on function public.is_system_admin() to authenticated;

-- IMPORTANT:
-- 1. Create the first system administrator through the Supabase Dashboard or
--    the admin Edge Function deployment bootstrap procedure.
-- 2. Never expose SUPABASE_SERVICE_ROLE_KEY in the web app.
-- 3. Existing project/observation data remains local until the later sync phase.
