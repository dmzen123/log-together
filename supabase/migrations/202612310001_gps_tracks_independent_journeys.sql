-- GPS tracks are continuous personal journeys, not case-scoped records.
-- A single track may span multiple projects/cases. Ownership is always the creator.
drop policy if exists gps_tracks_member_read on public.gps_tracks;
drop policy if exists gps_tracks_owner_write on public.gps_tracks;
drop policy if exists gps_points_member_read on public.gps_track_points;
drop policy if exists gps_points_admin_write on public.gps_track_points;
drop policy if exists gps_progress_owner on public.gps_track_sync_progress;

-- Remove the obsolete case association so a track cannot accidentally be tied
-- to one project by older clients or future sync code.
alter table public.gps_tracks drop column if exists project_id;

create policy gps_tracks_owner_read on public.gps_tracks
for select to authenticated
using (creator_user_id = auth.uid());

create policy gps_tracks_owner_write on public.gps_tracks
for all to authenticated
using (creator_user_id = auth.uid())
with check (creator_user_id = auth.uid());

create policy gps_points_owner_read on public.gps_track_points
for select to authenticated
using (
  exists (
    select 1 from public.gps_tracks t
    where t.id = gps_track_points.track_id
      and t.creator_user_id = auth.uid()
  )
);

create policy gps_points_owner_write on public.gps_track_points
for all to authenticated
using (
  exists (
    select 1 from public.gps_tracks t
    where t.id = gps_track_points.track_id
      and t.creator_user_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.gps_tracks t
    where t.id = gps_track_points.track_id
      and t.creator_user_id = auth.uid()
  )
);

create policy gps_progress_owner on public.gps_track_sync_progress
for all to authenticated
using (
  exists (
    select 1 from public.gps_tracks t
    where t.id = gps_track_sync_progress.track_id
      and t.creator_user_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.gps_tracks t
    where t.id = gps_track_sync_progress.track_id
      and t.creator_user_id = auth.uid()
  )
);
