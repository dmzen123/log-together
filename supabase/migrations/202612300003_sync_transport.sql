-- LOG TOGETHER sync payload tables. Apply after migrations 001 and 002.
create table if not exists public.observation_history (
  id uuid primary key,
  observation_id uuid not null references public.observations(id) on delete cascade,
  changed_at timestamptz not null,
  before_json jsonb not null,
  after_json jsonb not null,
  editor_user_id uuid not null references public.user_profiles(user_id)
);
create table if not exists public.observation_photos (
  id uuid primary key,
  observation_id uuid not null references public.observations(id) on delete cascade,
  object_key text not null unique,
  mime_type text not null,
  file_size_bytes bigint not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.gps_tracks (
  id uuid primary key,
  project_id uuid references public.projects(id) on delete restrict,
  creator_user_id uuid not null references public.user_profiles(user_id) on delete restrict,
  name text not null,
  started_at timestamptz not null,
  ended_at timestamptz,
  status text not null check (status in ('recording','paused','completed','deleted')),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz
);
create table if not exists public.gps_track_points (
  id uuid primary key,
  track_id uuid not null references public.gps_tracks(id) on delete cascade,
  sequence_no bigint not null,
  recorded_at timestamptz not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  altitude_m double precision,
  accuracy_m double precision,
  speed_mps double precision,
  heading_degrees double precision,
  unique(track_id, sequence_no)
);
create index if not exists idx_gps_points_track_sequence on public.gps_track_points(track_id, sequence_no);
create table if not exists public.gps_track_sync_progress (
  track_id uuid primary key references public.gps_tracks(id) on delete cascade,
  last_sequence_no bigint not null default -1,
  updated_at timestamptz not null default now()
);
create table if not exists public.attendance_events (
  id uuid primary key,
  user_id uuid not null references public.user_profiles(user_id) on delete restrict,
  event_type text not null check (event_type in ('clock_in','clock_out')),
  recorded_at timestamptz not null,
  latitude double precision,
  longitude double precision,
  accuracy_m double precision,
  created_at timestamptz not null default now()
);
create table if not exists public.sync_entity_snapshots (
  owner_user_id uuid not null references public.user_profiles(user_id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  payload_json jsonb not null,
  server_updated_at timestamptz not null default now(),
  primary key(entity_type, entity_id)
);
create table if not exists public.sync_idempotency (
  idempotency_key text primary key,
  user_id uuid not null references public.user_profiles(user_id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  completed_at timestamptz not null default now()
);

alter table public.observation_history enable row level security;
alter table public.observation_photos enable row level security;
alter table public.gps_tracks enable row level security;
alter table public.gps_track_points enable row level security;
alter table public.gps_track_sync_progress enable row level security;
alter table public.attendance_events enable row level security;
alter table public.sync_entity_snapshots enable row level security;
alter table public.sync_idempotency enable row level security;

create policy observation_history_read_member on public.observation_history for select to authenticated
using (exists(select 1 from public.observations o where o.id=observation_id and public.is_project_member(o.project_id)));
create policy observation_history_insert_author on public.observation_history for insert to authenticated
with check (editor_user_id=auth.uid() and exists(select 1 from public.observations o where o.id=observation_id and o.creator_user_id=auth.uid() and public.is_project_writable(o.project_id)));
create policy observation_photos_read_member on public.observation_photos for select to authenticated
using (exists(select 1 from public.observations o where o.id=observation_id and public.is_project_member(o.project_id)));
create policy observation_photos_write_author on public.observation_photos for all to authenticated
using (exists(select 1 from public.observations o where o.id=observation_id and o.creator_user_id=auth.uid() and public.is_project_writable(o.project_id)))
with check (exists(select 1 from public.observations o where o.id=observation_id and o.creator_user_id=auth.uid() and public.is_project_writable(o.project_id)));
create policy gps_tracks_member_read on public.gps_tracks for select to authenticated using (creator_user_id=auth.uid() or (project_id is not null and public.is_project_member(project_id)));
create policy gps_tracks_owner_write on public.gps_tracks for all to authenticated
using (creator_user_id=auth.uid() and (project_id is null or public.is_project_writable(project_id)))
with check (creator_user_id=auth.uid() and (project_id is null or public.is_project_member(project_id)));
create policy gps_points_member_read on public.gps_track_points for select to authenticated
using (exists(select 1 from public.gps_tracks t where t.id=track_id and (t.creator_user_id=auth.uid() or (t.project_id is not null and public.is_project_member(t.project_id)))));
create policy gps_points_admin_write on public.gps_track_points for all to authenticated
using (exists(select 1 from public.gps_tracks t where t.id=track_id and t.creator_user_id=auth.uid()))
with check (exists(select 1 from public.gps_tracks t where t.id=track_id and t.creator_user_id=auth.uid()));
create policy gps_progress_owner on public.gps_track_sync_progress for all to authenticated
using (exists(select 1 from public.gps_tracks t where t.id=track_id and t.creator_user_id=auth.uid()))
with check (exists(select 1 from public.gps_tracks t where t.id=track_id and t.creator_user_id=auth.uid()));
create policy attendance_self on public.attendance_events for all to authenticated
using (user_id=auth.uid()) with check (user_id=auth.uid());
create policy sync_snapshots_self on public.sync_entity_snapshots for all to authenticated using (owner_user_id=auth.uid()) with check (owner_user_id=auth.uid());
create policy sync_idempotency_self on public.sync_idempotency for all to authenticated
using (user_id=auth.uid()) with check (user_id=auth.uid());

grant select,insert,update,delete on public.observation_history, public.observation_photos,
 public.gps_tracks, public.gps_track_points, public.gps_track_sync_progress,
 public.attendance_events, public.sync_entity_snapshots, public.sync_idempotency to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('observation-photos','observation-photos',false,10485760,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=false, file_size_limit=10485760, allowed_mime_types=array['image/jpeg','image/png','image/webp'];
create policy observation_photo_objects_read on storage.objects for select to authenticated
using (bucket_id='observation-photos' and exists(
  select 1 from public.observations o where o.id::text=split_part(name,'/',2) and public.is_project_member(o.project_id)
));
create policy observation_photo_objects_insert on storage.objects for insert to authenticated
with check (bucket_id='observation-photos' and split_part(name,'/',1)=auth.uid()::text and exists(
  select 1 from public.observations o where o.id::text=split_part(name,'/',2) and o.creator_user_id=auth.uid() and public.is_project_writable(o.project_id)
));
create policy observation_photo_objects_update on storage.objects for update to authenticated
using (bucket_id='observation-photos' and split_part(name,'/',1)=auth.uid()::text)
with check (bucket_id='observation-photos' and split_part(name,'/',1)=auth.uid()::text);

-- Sync a locally prepared member list without exposing account-name lookup.
create or replace function public.add_project_member_by_user_id(p_project_id uuid, p_user_id uuid, p_membership_role text default 'member')
returns uuid language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_project_admin(p_project_id) then raise exception 'Only case administrators can manage members'; end if;
  if p_membership_role not in ('member', 'admin') then raise exception 'Invalid membership role'; end if;
  if not exists (select 1 from public.user_profiles where user_id=p_user_id and approval_status='approved') then
    raise exception 'Account not found or not active';
  end if;
  insert into public.project_members(project_id,user_id,membership_role,removed_at)
  values (p_project_id,p_user_id,p_membership_role,null)
  on conflict(project_id,user_id) do update
    set membership_role=case when project_members.membership_role='owner' then 'owner' else excluded.membership_role end,
        removed_at=null;
  return p_user_id;
end;
$$;
revoke all on function public.add_project_member_by_user_id(uuid,uuid,text) from public;
grant execute on function public.add_project_member_by_user_id(uuid,uuid,text) to authenticated;

create policy observation_photo_objects_delete on storage.objects for delete to authenticated
using (bucket_id='observation-photos' and split_part(name,'/',1)=auth.uid()::text);
