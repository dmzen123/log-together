-- Disabled/pending accounts lose project access immediately, without waiting
-- for an existing JWT access token to expire.
begin;

insert into auth.users(id, email) values
  ('11000000-0000-4000-8000-000000000001', 'owner-disabled-test@test.invalid'),
  ('11000000-0000-4000-8000-000000000002', 'admin-disabled-test@test.invalid'),
  ('11000000-0000-4000-8000-000000000003', 'member-disabled-test@test.invalid');

insert into public.user_profiles(user_id, account_name, nickname, role, approval_status) values
  ('11000000-0000-4000-8000-000000000001', 'owner_disabled_test', 'Owner', 'member', 'approved'),
  ('11000000-0000-4000-8000-000000000002', 'admin_disabled_test', 'Admin', 'member', 'approved'),
  ('11000000-0000-4000-8000-000000000003', 'member_disabled_test', 'Member', 'member', 'approved');

set local role authenticated;
select set_config('request.jwt.claim.sub', '11000000-0000-4000-8000-000000000001', true);
insert into public.projects(id, name, start_date, end_date, creator_user_id)
values ('21000000-0000-4000-8000-000000000001', 'Disabled access test', '2026-12-01', '2026-12-02', '11000000-0000-4000-8000-000000000001');
select public.add_project_member('21000000-0000-4000-8000-000000000001', 'admin_disabled_test', 'admin');
select public.add_project_member('21000000-0000-4000-8000-000000000001', 'member_disabled_test', 'member');

-- Seed personal GPS and attendance rows while the admin account is approved.
set local role authenticated;
select set_config('request.jwt.claim.sub', '11000000-0000-4000-8000-000000000002', true);
insert into public.gps_tracks(id, creator_user_id, name, started_at, status, created_at, updated_at)
values ('31000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000002', 'Admin track', now(), 'completed', now(), now());
insert into public.attendance_events(id, user_id, event_type, recorded_at)
values ('32000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000002', 'clock_in', now());

reset role;
select set_config('request.jwt.claim.sub', '', true);
update public.user_profiles set approval_status = 'disabled'
where user_id = '11000000-0000-4000-8000-000000000002';

set local role authenticated;
select set_config('request.jwt.claim.sub', '11000000-0000-4000-8000-000000000002', true);
do $$
begin
  if public.is_project_member('21000000-0000-4000-8000-000000000001') then
    raise exception 'Disabled case admin still passes membership check';
  end if;
  if public.is_project_admin('21000000-0000-4000-8000-000000000001') then
    raise exception 'Disabled case admin still passes admin check';
  end if;
  if (select count(*) from public.projects) <> 0 then
    raise exception 'Disabled case admin can still read project data';
  end if;
  if (select count(*) from public.gps_tracks) <> 0 then
    raise exception 'Disabled account can still read personal GPS tracks';
  end if;
  if (select count(*) from public.attendance_events) <> 0 then
    raise exception 'Disabled account can still read personal attendance data';
  end if;
  if public.claim_mobile_session('disabled-account-device-0001') then
    raise exception 'Disabled account can still claim a mobile session';
  end if;
end
$$;

reset role;
select set_config('request.jwt.claim.sub', '', true);
update public.user_profiles set approval_status = 'pending'
where user_id = '11000000-0000-4000-8000-000000000003';

set local role authenticated;
select set_config('request.jwt.claim.sub', '11000000-0000-4000-8000-000000000003', true);
do $$
begin
  if public.is_project_member('21000000-0000-4000-8000-000000000001') then
    raise exception 'Pending case member still passes membership check';
  end if;
  if (select count(*) from public.projects) <> 0 then
    raise exception 'Pending case member can still read project data';
  end if;
  if public.claim_mobile_session('pending-account-device-0001') then
    raise exception 'Pending account can still claim a mobile session';
  end if;
end
$$;

-- Storage object mutations must follow the same ownership, membership, and
-- active-case gate as observation-photo metadata mutations.
do $$
declare
  update_using text;
  update_check text;
  delete_using text;
begin
  select qual, with_check into update_using, update_check
  from pg_policies
  where schemaname = 'storage' and tablename = 'objects'
    and policyname = 'observation_photo_objects_update';

  select qual into delete_using
  from pg_policies
  where schemaname = 'storage' and tablename = 'objects'
    and policyname = 'observation_photo_objects_delete';

  if update_using is null or update_check is null or delete_using is null then
    raise exception 'Expected observation photo storage policies are missing';
  end if;
  if update_using not like '%is_project_member%' or update_using not like '%is_project_writable%'
     or update_check not like '%is_project_member%' or update_check not like '%is_project_writable%' then
    raise exception 'Photo object update policy is missing membership or active-case checks';
  end if;
  if delete_using not like '%is_project_member%' or delete_using not like '%is_project_writable%' then
    raise exception 'Photo object delete policy is missing membership or active-case checks';
  end if;
end
$$;

-- GPS tracks tied to a case must not remain visible to a removed member,
-- and all writes must stop when the case is completed or membership is revoked.
do $gps$
declare
  track_read text;
  track_using text;
  track_check text;
  point_read text;
  point_using text;
  point_check text;
  progress_using text;
  progress_check text;
begin
  select qual into track_read from pg_policies
    where schemaname='public' and tablename='gps_tracks' and policyname='gps_tracks_member_read';
  select qual, with_check into track_using, track_check from pg_policies
    where schemaname='public' and tablename='gps_tracks' and policyname='gps_tracks_owner_write';
  select qual into point_read from pg_policies
    where schemaname='public' and tablename='gps_track_points' and policyname='gps_points_member_read';
  select qual, with_check into point_using, point_check from pg_policies
    where schemaname='public' and tablename='gps_track_points' and policyname='gps_points_admin_write';
  select qual, with_check into progress_using, progress_check from pg_policies
    where schemaname='public' and tablename='gps_track_sync_progress' and policyname='gps_progress_owner';

  if track_read is null or track_read not like '%is_project_member%' or track_read not like '%project_id IS NULL%' then
    raise exception 'Case-linked GPS tracks are not gated by active membership';
  end if;
  if track_using is null or track_check is null
     or track_using not like '%is_project_writable%' or track_check not like '%is_project_writable%'
     or track_using not like '%is_project_member%' or track_check not like '%is_project_member%' then
    raise exception 'GPS track writes are missing membership or active-case checks';
  end if;
  if point_read is null or point_read not like '%is_project_member%' or point_read not like '%project_id IS NULL%' then
    raise exception 'GPS point reads are not gated by active membership';
  end if;
  if point_using is null or point_check is null
     or point_using not like '%is_project_writable%' or point_check not like '%is_project_writable%'
     or point_using not like '%is_project_member%' or point_check not like '%is_project_member%' then
    raise exception 'GPS point writes are missing membership or active-case checks';
  end if;
  if progress_using is null or progress_check is null
     or progress_using not like '%is_project_writable%' or progress_check not like '%is_project_writable%'
     or progress_using not like '%is_project_member%' or progress_check not like '%is_project_member%' then
    raise exception 'GPS sync progress writes are missing membership or active-case checks';
  end if;

  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and (
      (tablename = 'gps_tracks' and policyname = 'gps_tracks_owner_read')
      or (tablename = 'gps_track_points' and policyname in ('gps_points_owner_read', 'gps_points_owner_write'))
    )
  ) then
    raise exception 'Legacy owner-only GPS policies remain and could bypass the tightened policies';
  end if;
end
$gps$;
rollback;
