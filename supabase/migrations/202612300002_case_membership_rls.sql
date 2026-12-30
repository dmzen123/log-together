-- LOG TOGETHER case membership and row-level authorization.
-- Apply only after the account-auth migration on the dedicated LOG TOGETHER Supabase project.

create table if not exists public.projects (
  id uuid primary key,
  name text not null check (length(btrim(name)) > 0),
  start_date date not null,
  end_date date not null,
  description text not null default '',
  status text not null default '進行中' check (status in ('進行中', '已完成')),
  creator_user_id uuid not null references public.user_profiles(user_id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  check (end_date >= start_date)
);

create table if not exists public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.user_profiles(user_id) on delete restrict,
  membership_role text not null default 'member' check (membership_role in ('owner', 'admin', 'member')),
  joined_at timestamptz not null default now(),
  sort_order integer not null default 0,
  removed_at timestamptz,
  primary key (project_id, user_id)
);
create index if not exists idx_project_members_user_active on public.project_members(user_id, project_id) where removed_at is null;

create table if not exists public.zones (
  id uuid primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, project_id)
);

create table if not exists public.observations (
  id uuid primary key,
  project_id uuid not null references public.projects(id) on delete restrict,
  zone_id uuid not null,
  creator_user_id uuid not null references public.user_profiles(user_id) on delete restrict,
  creator_nickname_snapshot text not null default '',
  species_id uuid,
  species_name_snapshot text not null,
  scientific_name_snapshot text not null default '',
  count_value integer,
  count_is_unknown boolean not null default false,
  observed_at timestamptz not null,
  latitude double precision,
  longitude double precision,
  gps_accuracy_m double precision,
  altitude_m double precision,
  direction text,
  habitat_value text not null default '',
  behavior_value text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (zone_id, project_id) references public.zones(id, project_id) on delete restrict,
  check ((count_is_unknown and count_value is null) or (not count_is_unknown and count_value > 0)),
  check ((latitude is null and longitude is null) or (latitude between -90 and 90 and longitude between -180 and 180))
);
create index if not exists idx_observations_project_date on public.observations(project_id, observed_at desc);
create index if not exists idx_observations_zone_date on public.observations(zone_id, observed_at desc);
create index if not exists idx_observations_creator on public.observations(creator_user_id, observed_at desc);

-- Security-definer helpers avoid recursive RLS checks on project_members.
create or replace function public.is_project_member(p_project_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.project_members pm
    where pm.project_id = p_project_id and pm.user_id = auth.uid() and pm.removed_at is null
  );
$$;

create or replace function public.is_project_admin(p_project_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.project_members pm
    where pm.project_id = p_project_id and pm.user_id = auth.uid()
      and pm.removed_at is null and pm.membership_role in ('owner', 'admin')
  );
$$;

create or replace function public.is_project_writable(p_project_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.projects p
    where p.id = p_project_id and p.status = '進行中' and p.archived_at is null);
$$;
create or replace function public.can_view_user_profile(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select p_user_id = auth.uid()
    or public.is_system_admin()
    or exists (
      select 1 from public.project_members mine
      join public.project_members theirs on theirs.project_id = mine.project_id
      where mine.user_id = auth.uid() and mine.removed_at is null
        and theirs.user_id = p_user_id and theirs.removed_at is null
    );
$$;

-- Every new case automatically starts with its creator as the owner/member.
create or replace function public.add_project_creator_membership()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.project_members(project_id, user_id, membership_role)
  values (new.id, new.creator_user_id, 'owner');
  return new;
end;
$$;
drop trigger if exists trg_add_project_creator_membership on public.projects;
create trigger trg_add_project_creator_membership after insert on public.projects
for each row execute function public.add_project_creator_membership();

-- The original owner cannot be removed or demoted; multiple admins are supported.
create or replace function public.guard_project_owner_membership()
returns trigger language plpgsql security definer set search_path = public
as $$
declare v_creator_user_id uuid;
begin
  if tg_op = 'INSERT' then
    if new.membership_role = 'owner' then
      select creator_user_id into v_creator_user_id from public.projects where id = new.project_id;
      if new.user_id <> v_creator_user_id then raise exception 'Only the original case creator can be owner'; end if;
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.membership_role = 'owner' then raise exception 'The case owner membership cannot be removed'; end if;
    return old;
  end if;
  if old.membership_role = 'owner' and (new.membership_role <> 'owner' or new.removed_at is not null) then
    raise exception 'The case owner membership cannot be changed or deactivated';
  end if;
  if old.membership_role <> 'owner' and new.membership_role = 'owner' then
    raise exception 'Only the original case creator can be owner';
  end if;
  if new.project_id <> old.project_id or new.user_id <> old.user_id then
    raise exception 'Project membership identity cannot be changed';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_project_owner_membership on public.project_members;
create trigger trg_guard_project_owner_membership before insert or update or delete on public.project_members
for each row execute function public.guard_project_owner_membership();
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.zones enable row level security;
alter table public.observations enable row level security;

drop policy if exists projects_select_members on public.projects;
create policy projects_select_members on public.projects for select to authenticated
using (public.is_project_member(id));
drop policy if exists projects_insert_creator on public.projects;
create policy projects_insert_creator on public.projects for insert to authenticated
with check (creator_user_id = auth.uid() and exists (select 1 from public.user_profiles p where p.user_id = auth.uid() and p.approval_status = 'approved'));
drop policy if exists projects_update_admins on public.projects;
create policy projects_update_admins on public.projects for update to authenticated
using (public.is_project_admin(id)) with check (public.is_project_admin(id));
drop policy if exists projects_delete_admins on public.projects;
create policy projects_delete_admins on public.projects for delete to authenticated
using (public.is_project_admin(id));

drop policy if exists project_members_select_members on public.project_members;
create policy project_members_select_members on public.project_members for select to authenticated
using (public.is_project_member(project_id));
drop policy if exists project_members_insert_admins on public.project_members;
create policy project_members_insert_admins on public.project_members for insert to authenticated
with check (public.is_project_admin(project_id));
drop policy if exists project_members_update_admins on public.project_members;
create policy project_members_update_admins on public.project_members for update to authenticated
using (public.is_project_admin(project_id)) with check (public.is_project_admin(project_id));
drop policy if exists project_members_delete_admins on public.project_members;
create policy project_members_delete_admins on public.project_members for delete to authenticated
using (public.is_project_admin(project_id));

drop policy if exists zones_select_members on public.zones;
create policy zones_select_members on public.zones for select to authenticated
using (public.is_project_member(project_id));
drop policy if exists zones_insert_admins on public.zones;
create policy zones_insert_admins on public.zones for insert to authenticated
with check (public.is_project_admin(project_id) and public.is_project_writable(project_id));
drop policy if exists zones_update_admins on public.zones;
create policy zones_update_admins on public.zones for update to authenticated
using (public.is_project_admin(project_id) and public.is_project_writable(project_id)) with check (public.is_project_admin(project_id) and public.is_project_writable(project_id));
drop policy if exists zones_delete_admins on public.zones;
create policy zones_delete_admins on public.zones for delete to authenticated
using (public.is_project_admin(project_id) and public.is_project_writable(project_id));

-- Members can read case records. Only the original author may edit or delete a record,
-- including when the editor is a case owner/admin.
drop policy if exists observations_select_members on public.observations;
create policy observations_select_members on public.observations for select to authenticated
using (public.is_project_member(project_id));
drop policy if exists observations_insert_members on public.observations;
create policy observations_insert_members on public.observations for insert to authenticated
with check (creator_user_id = auth.uid() and public.is_project_member(project_id) and public.is_project_writable(project_id));
drop policy if exists observations_update_author_only on public.observations;
create policy observations_update_author_only on public.observations for update to authenticated
using (creator_user_id = auth.uid() and public.is_project_member(project_id) and public.is_project_writable(project_id))
with check (creator_user_id = auth.uid() and public.is_project_member(project_id) and public.is_project_writable(project_id));
drop policy if exists observations_delete_author_only on public.observations;
create policy observations_delete_author_only on public.observations for delete to authenticated
using (creator_user_id = auth.uid() and public.is_project_member(project_id) and public.is_project_writable(project_id));

-- Permit profile names to be displayed to fellow members of the same case only.
drop policy if exists "profile read self or system admin" on public.user_profiles;
create policy profile_read_self_admin_or_case_colleagues on public.user_profiles for select to authenticated
using (public.can_view_user_profile(user_id));

grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.project_members to authenticated;
grant select, insert, update, delete on public.zones to authenticated;
grant select, insert, update, delete on public.observations to authenticated;
revoke all on function public.is_project_member(uuid) from public;
revoke all on function public.is_project_admin(uuid) from public;
revoke all on function public.is_project_writable(uuid) from public;
revoke all on function public.can_view_user_profile(uuid) from public;
grant execute on function public.is_project_member(uuid) to authenticated;
grant execute on function public.is_project_admin(uuid) to authenticated;
grant execute on function public.is_project_writable(uuid) to authenticated;
grant execute on function public.can_view_user_profile(uuid) to authenticated;

-- Regional administrators intentionally receive no automatic cross-case access.
-- System-account administration remains separate from case membership.
-- Case admins add accounts by account name; lookup stays server-side and case-scoped.
create or replace function public.add_project_member(p_project_id uuid, p_account_name text, p_membership_role text default 'member')
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_user_id uuid;
begin
  if not public.is_project_admin(p_project_id) then raise exception 'Only case administrators can manage members'; end if;
  if p_membership_role not in ('member', 'admin') then raise exception 'Invalid membership role'; end if;
  select user_id into v_user_id from public.user_profiles
    where account_name_normalized = lower(btrim(p_account_name)) and approval_status = 'approved';
  if v_user_id is null then raise exception 'Account not found or not active'; end if;
  insert into public.project_members(project_id, user_id, membership_role, removed_at)
  values (p_project_id, v_user_id, p_membership_role, null)
  on conflict (project_id, user_id) do update
    set membership_role = case when project_members.membership_role = 'owner' then 'owner' else excluded.membership_role end,
        removed_at = null;
  return v_user_id;
end;
$$;

create or replace function public.remove_project_member(p_project_id uuid, p_user_id uuid)
returns boolean language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_project_admin(p_project_id) then raise exception 'Only case administrators can manage members'; end if;
  if exists (select 1 from public.project_members where project_id = p_project_id and user_id = p_user_id and membership_role = 'owner') then
    raise exception 'The case owner cannot be removed';
  end if;
  update public.project_members set removed_at = now()
    where project_id = p_project_id and user_id = p_user_id and removed_at is null;
  return found;
end;
$$;
revoke all on function public.add_project_member(uuid, text, text) from public;
revoke all on function public.remove_project_member(uuid, uuid) from public;
grant execute on function public.add_project_member(uuid, text, text) to authenticated;
grant execute on function public.remove_project_member(uuid, uuid) to authenticated;

-- Keep the project identity and original creator immutable after creation.
create or replace function public.guard_project_identity()
returns trigger language plpgsql set search_path = public
as $$
begin
  if new.id <> old.id or new.creator_user_id <> old.creator_user_id then
    raise exception 'Case identity and original creator cannot be changed';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_guard_project_identity on public.projects;
create trigger trg_guard_project_identity before update on public.projects
for each row execute function public.guard_project_identity();

-- A record cannot be reassigned to a different case or another author.
create or replace function public.guard_observation_identity()
returns trigger language plpgsql set search_path = public
as $$
begin
  if new.id <> old.id or new.project_id <> old.project_id or new.creator_user_id <> old.creator_user_id then
    raise exception 'Observation identity, case, and original author cannot be changed';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_guard_observation_identity on public.observations;
create trigger trg_guard_observation_identity before update on public.observations
for each row execute function public.guard_observation_identity();
