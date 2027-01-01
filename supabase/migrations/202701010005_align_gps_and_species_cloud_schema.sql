-- Align cloud schema with the product data model.
-- GPS journeys are personal, continuous records and must never depend on cases.
-- Existing track and point rows are preserved; only the obsolete nullable link is removed.

drop policy if exists gps_tracks_member_read on public.gps_tracks;
drop policy if exists gps_tracks_owner_read on public.gps_tracks;
drop policy if exists gps_tracks_owner_write on public.gps_tracks;
drop policy if exists gps_points_member_read on public.gps_track_points;
drop policy if exists gps_points_owner_read on public.gps_track_points;
drop policy if exists gps_points_admin_write on public.gps_track_points;
drop policy if exists gps_points_owner_write on public.gps_track_points;
drop policy if exists gps_progress_owner on public.gps_track_sync_progress;

alter table public.gps_tracks drop constraint if exists gps_tracks_project_id_fkey;
alter table public.gps_tracks drop column if exists project_id;

create policy gps_tracks_owner_read on public.gps_tracks
for select to authenticated
using (public.is_approved_account() and creator_user_id = auth.uid());

create policy gps_tracks_owner_write on public.gps_tracks
for all to authenticated
using (public.is_approved_account() and creator_user_id = auth.uid())
with check (public.is_approved_account() and creator_user_id = auth.uid());

create policy gps_points_owner_read on public.gps_track_points
for select to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t
  where t.id = gps_track_points.track_id and t.creator_user_id = auth.uid()
));

create policy gps_points_owner_write on public.gps_track_points
for all to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t
  where t.id = gps_track_points.track_id and t.creator_user_id = auth.uid()
))
with check (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t
  where t.id = gps_track_points.track_id and t.creator_user_id = auth.uid()
));

create policy gps_progress_owner on public.gps_track_sync_progress
for all to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t
  where t.id = gps_track_sync_progress.track_id and t.creator_user_id = auth.uid()
))
with check (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t
  where t.id = gps_track_sync_progress.track_id and t.creator_user_id = auth.uid()
));

-- The shared species master list is required by both the admin editor and
-- every device's cloud download. Earlier source migrations defined it, but
-- the active cloud project did not have the table.
create table if not exists public.species_catalog (
  id uuid primary key default gen_random_uuid(),
  common_name text not null,
  scientific_name text not null default '',
  kingdom text not null default '',
  phylum text not null default '',
  class_name text not null default '',
  order_name text not null default '',
  family text not null default '',
  genus text not null default '',
  species_name text not null default '',
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null default auth.uid()
);

create unique index if not exists species_catalog_common_name_normalized_uidx
  on public.species_catalog (lower(btrim(common_name)));
create index if not exists species_catalog_taxonomy_idx
  on public.species_catalog (class_name, order_name, family, common_name);

alter table public.species_catalog enable row level security;
grant select, insert, update, delete on public.species_catalog to authenticated;

create or replace function public.is_species_catalog_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_profiles up
    where up.user_id = auth.uid()
      and up.approval_status = 'approved'
      and up.role = 'system_admin'
  );
$$;
revoke all on function public.is_species_catalog_admin() from public;
grant execute on function public.is_species_catalog_admin() to authenticated;

drop policy if exists species_catalog_approved_read on public.species_catalog;
create policy species_catalog_approved_read on public.species_catalog
for select to authenticated
using (public.is_approved_account());

drop policy if exists species_catalog_admin_insert on public.species_catalog;
create policy species_catalog_admin_insert on public.species_catalog
for insert to authenticated
with check (public.is_species_catalog_admin() and updated_by = auth.uid());

drop policy if exists species_catalog_admin_update on public.species_catalog;
create policy species_catalog_admin_update on public.species_catalog
for update to authenticated
using (public.is_species_catalog_admin())
with check (public.is_species_catalog_admin() and updated_by = auth.uid());

drop policy if exists species_catalog_admin_delete on public.species_catalog;
create policy species_catalog_admin_delete on public.species_catalog
for delete to authenticated
using (public.is_species_catalog_admin());
