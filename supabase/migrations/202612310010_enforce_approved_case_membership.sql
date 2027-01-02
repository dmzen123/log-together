-- Disabled or pending accounts must lose case access immediately, even while an
-- already-issued access token remains valid. Membership alone is not sufficient.
create or replace function public.is_project_member(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members pm
    join public.user_profiles up on up.user_id = pm.user_id
    where pm.project_id = p_project_id
      and pm.user_id = auth.uid()
      and pm.removed_at is null
      and up.approval_status = 'approved'
  );
$$;

create or replace function public.is_project_admin(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members pm
    join public.user_profiles up on up.user_id = pm.user_id
    where pm.project_id = p_project_id
      and pm.user_id = auth.uid()
      and pm.removed_at is null
      and pm.membership_role in ('owner', 'admin')
      and up.approval_status = 'approved'
  );
$$;

revoke all on function public.is_project_member(uuid) from public;
revoke all on function public.is_project_admin(uuid) from public;
grant execute on function public.is_project_member(uuid) to authenticated;
grant execute on function public.is_project_admin(uuid) to authenticated;

-- Apply the same approval gate to account-owned data that is not tied to a case.
create or replace function public.is_approved_account()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_profiles
    where user_id = auth.uid() and approval_status = 'approved'
  );
$$;
revoke all on function public.is_approved_account() from public;
grant execute on function public.is_approved_account() to authenticated;

-- A still-valid token from a disabled/pending account must not be able to
-- reclaim or reserve a mobile device session after account access is revoked.
create or replace function public.claim_mobile_session(p_device_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_user_id uuid := auth.uid();
  v_existing_device text;
begin
  if v_user_id is null or not public.is_approved_account()
     or p_device_id is null or length(p_device_id) < 16 then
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
$function$;
revoke all on function public.claim_mobile_session(text) from public;
grant execute on function public.claim_mobile_session(text) to authenticated;

-- Remove both the intended policy names and legacy owner-only policy names.
-- PostgreSQL combines permissive policies with OR, so leaving a legacy policy
-- would bypass the tightened membership and writable-project checks.
drop policy if exists gps_tracks_owner_read on public.gps_tracks;
drop policy if exists gps_tracks_member_read on public.gps_tracks;
create policy gps_tracks_member_read on public.gps_tracks for select to authenticated
using (public.is_approved_account() and (
  (project_id is null and creator_user_id = auth.uid())
  or (project_id is not null and public.is_project_member(project_id))
));

drop policy if exists gps_tracks_owner_write on public.gps_tracks;
create policy gps_tracks_owner_write on public.gps_tracks for all to authenticated
using (public.is_approved_account() and creator_user_id = auth.uid()
  and (project_id is null or (public.is_project_member(project_id) and public.is_project_writable(project_id))))
with check (public.is_approved_account() and creator_user_id = auth.uid()
  and (project_id is null or (public.is_project_member(project_id) and public.is_project_writable(project_id))));

drop policy if exists gps_points_owner_read on public.gps_track_points;
drop policy if exists gps_points_member_read on public.gps_track_points;
create policy gps_points_member_read on public.gps_track_points for select to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t where t.id = track_id
    and ((t.project_id is null and t.creator_user_id = auth.uid())
      or (t.project_id is not null and public.is_project_member(t.project_id)))
));

drop policy if exists gps_points_owner_write on public.gps_track_points;
drop policy if exists gps_points_admin_write on public.gps_track_points;
create policy gps_points_admin_write on public.gps_track_points for all to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t where t.id = track_id and t.creator_user_id = auth.uid()
    and (t.project_id is null or (public.is_project_member(t.project_id) and public.is_project_writable(t.project_id)))
))
with check (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t where t.id = track_id and t.creator_user_id = auth.uid()
    and (t.project_id is null or (public.is_project_member(t.project_id) and public.is_project_writable(t.project_id)))
));

drop policy if exists gps_progress_owner on public.gps_track_sync_progress;
create policy gps_progress_owner on public.gps_track_sync_progress for all to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t where t.id = track_id and t.creator_user_id = auth.uid()
    and (t.project_id is null or (public.is_project_member(t.project_id) and public.is_project_writable(t.project_id)))
))
with check (public.is_approved_account() and exists (
  select 1 from public.gps_tracks t where t.id = track_id and t.creator_user_id = auth.uid()
    and (t.project_id is null or (public.is_project_member(t.project_id) and public.is_project_writable(t.project_id)))
));

drop policy if exists attendance_self on public.attendance_events;
create policy attendance_self on public.attendance_events for all to authenticated
using (public.is_approved_account() and user_id = auth.uid())
with check (public.is_approved_account() and user_id = auth.uid());

drop policy if exists sync_snapshots_self on public.sync_entity_snapshots;
create policy sync_snapshots_self on public.sync_entity_snapshots for all to authenticated
using (public.is_approved_account() and owner_user_id = auth.uid())
with check (public.is_approved_account() and owner_user_id = auth.uid());

drop policy if exists sync_idempotency_self on public.sync_idempotency;
create policy sync_idempotency_self on public.sync_idempotency for all to authenticated
using (public.is_approved_account() and user_id = auth.uid())
with check (public.is_approved_account() and user_id = auth.uid());

drop policy if exists observation_history_read_member on public.observation_history;
create policy observation_history_read_member on public.observation_history for select to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.observations o
  where o.id = observation_id and public.is_project_member(o.project_id)
));

drop policy if exists observation_history_insert_author on public.observation_history;
create policy observation_history_insert_author on public.observation_history for insert to authenticated
with check (public.is_approved_account() and editor_user_id = auth.uid() and exists (
  select 1 from public.observations o
  where o.id = observation_id and o.creator_user_id = auth.uid()
    and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
));

drop policy if exists observation_photos_read_member on public.observation_photos;
create policy observation_photos_read_member on public.observation_photos for select to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.observations o
  where o.id = observation_id and public.is_project_member(o.project_id)
));

drop policy if exists observation_photos_write_author on public.observation_photos;
create policy observation_photos_write_author on public.observation_photos for all to authenticated
using (public.is_approved_account() and exists (
  select 1 from public.observations o
  where o.id = observation_id and o.creator_user_id = auth.uid()
    and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
))
with check (public.is_approved_account() and exists (
  select 1 from public.observations o
  where o.id = observation_id and o.creator_user_id = auth.uid()
    and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
));

drop policy if exists observation_photo_objects_read on storage.objects;
create policy observation_photo_objects_read on storage.objects for select to authenticated
using (public.is_approved_account() and bucket_id = 'observation-photos' and exists (
  select 1 from public.observations o
  where o.id::text = split_part(name, '/', 2) and public.is_project_member(o.project_id)
));

drop policy if exists observation_photo_objects_insert on storage.objects;
create policy observation_photo_objects_insert on storage.objects for insert to authenticated
with check (public.is_approved_account() and bucket_id = 'observation-photos'
  and split_part(name, '/', 1) = auth.uid()::text and exists (
    select 1 from public.observations o
    where o.id::text = split_part(name, '/', 2) and o.creator_user_id = auth.uid()
      and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
  ));

drop policy if exists observation_photo_objects_update on storage.objects;
create policy observation_photo_objects_update on storage.objects for update to authenticated
using (public.is_approved_account() and bucket_id = 'observation-photos'
  and split_part(name, '/', 1) = auth.uid()::text and exists (
    select 1 from public.observations o
    where o.id::text = split_part(name, '/', 2) and o.creator_user_id = auth.uid()
      and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
  ))
with check (public.is_approved_account() and bucket_id = 'observation-photos'
  and split_part(name, '/', 1) = auth.uid()::text and exists (
    select 1 from public.observations o
    where o.id::text = split_part(name, '/', 2) and o.creator_user_id = auth.uid()
      and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
  ));

drop policy if exists observation_photo_objects_delete on storage.objects;
create policy observation_photo_objects_delete on storage.objects for delete to authenticated
using (public.is_approved_account() and bucket_id = 'observation-photos'
  and split_part(name, '/', 1) = auth.uid()::text and exists (
    select 1 from public.observations o
    where o.id::text = split_part(name, '/', 2) and o.creator_user_id = auth.uid()
      and public.is_project_member(o.project_id) and public.is_project_writable(o.project_id)
  ));
