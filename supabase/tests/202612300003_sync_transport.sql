-- Smoke tests for cloud sync tables, storage access and GPS point ownership.
begin;
insert into auth.users(id,email) values
 ('11000000-0000-4000-8000-000000000001','sync-owner@test.invalid'),
 ('11000000-0000-4000-8000-000000000002','sync-member@test.invalid'),
 ('11000000-0000-4000-8000-000000000003','sync-outsider@test.invalid'),
 ('11000000-0000-4000-8000-000000000004','sync-admin@test.invalid');
insert into public.user_profiles(user_id,account_name,nickname,role,approval_status) values
 ('11000000-0000-4000-8000-000000000001','syncowner','Sync Owner','member','approved'),
 ('11000000-0000-4000-8000-000000000002','syncmember','Sync Member','member','approved'),
 ('11000000-0000-4000-8000-000000000003','syncoutsider','Sync Outsider','member','approved'),
 ('11000000-0000-4000-8000-000000000004','syncadmin','Sync Admin','member','approved');

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
insert into public.projects(id,name,start_date,end_date,creator_user_id)
values ('21000000-0000-4000-8000-000000000001','Sync test case','2026-12-30','2026-12-30','11000000-0000-4000-8000-000000000001');
select public.add_project_member('21000000-0000-4000-8000-000000000001','syncmember','member');
select public.add_project_member('21000000-0000-4000-8000-000000000001','syncadmin','admin');
insert into public.zones(id,project_id,name)
values ('31000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001','Sync zone');
-- Attendance is private to the account, even inside a shared case.
insert into public.attendance_events(id,user_id,event_type,recorded_at)
values ('71000000-0000-4000-8000-000000000002','11000000-0000-4000-8000-000000000001','clock_in',now());

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
insert into public.observations(id,project_id,zone_id,creator_user_id,species_name_snapshot,count_value,observed_at)
values ('41000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001','31000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000002','Sync species',1,now());
insert into public.gps_tracks(id,project_id,creator_user_id,name,started_at,status,created_at,updated_at)
values ('51000000-0000-4000-8000-000000000001',null,'11000000-0000-4000-8000-000000000002','Field walk',now(),'completed',now(),now());
insert into public.gps_track_points(id,track_id,sequence_no,recorded_at,latitude,longitude)
values ('61000000-0000-4000-8000-000000000001','51000000-0000-4000-8000-000000000001',0,now(),24.1,120.6);
insert into public.gps_track_sync_progress(track_id,last_sequence_no)
values ('51000000-0000-4000-8000-000000000001',0);
insert into public.attendance_events(id,user_id,event_type,recorded_at)
values ('71000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000002','clock_in',now());
do $sync_test$ begin
 if (select count(*) from public.attendance_events) <> 1
   or not exists (select 1 from public.attendance_events where user_id=auth.uid()) then
   raise exception 'An account can only read its own attendance events';
 end if;
 begin
   insert into public.attendance_events(id,user_id,event_type,recorded_at)
   values ('71000000-0000-4000-8000-000000000003','11000000-0000-4000-8000-000000000001','clock_out',now());
   raise exception 'An account inserted attendance for another user';
 exception when insufficient_privilege then null;
 end;
end $sync_test$;
insert into public.observation_photos(id,observation_id,object_key,mime_type,file_size_bytes)
values ('81000000-0000-4000-8000-000000000001','41000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000002/41000000-0000-4000-8000-000000000001/81000000-0000-4000-8000-000000000001.jpg','image/jpeg',1024);
insert into storage.objects(id,bucket_id,name)
values ('91000000-0000-4000-8000-000000000001','observation-photos','11000000-0000-4000-8000-000000000002/41000000-0000-4000-8000-000000000001/81000000-0000-4000-8000-000000000001.jpg');
insert into public.sync_idempotency(idempotency_key,user_id,entity_type,entity_id)
values ('sync-test-key','11000000-0000-4000-8000-000000000002','gps_track','51000000-0000-4000-8000-000000000001');
insert into public.sync_entity_snapshots(owner_user_id,entity_type,entity_id,payload_json)
values ('11000000-0000-4000-8000-000000000002','gps_track','51000000-0000-4000-8000-000000000001','{"name":"Field walk"}');

-- A case administrator may read shared observations but cannot edit/delete another member's record.
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000004',true);
do $sync_test$ begin
 if (select count(*) from public.observations where id='41000000-0000-4000-8000-000000000001') <> 1 then
   raise exception 'Case administrator cannot read shared observation';
 end if;
 update public.observations set notes='forged by case admin'
 where id='41000000-0000-4000-8000-000000000001';
 if not exists (select 1 from public.observations where id='41000000-0000-4000-8000-000000000001' and notes='') then
   raise exception 'Case administrator edited another member observation';
 end if;
 delete from public.observations where id='41000000-0000-4000-8000-000000000001';
 if (select count(*) from public.observations where id='41000000-0000-4000-8000-000000000001') <> 1 then
   raise exception 'Case administrator deleted another member observation';
 end if;
end $sync_test$;

-- Case owner can read the member's photo and its private Storage object,
-- but cannot read the member's personal attendance or sync bookkeeping.
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
do $sync_test$ begin
 update public.observations set notes='forged by case owner'
 where id='41000000-0000-4000-8000-000000000001';
 if not exists (select 1 from public.observations where id='41000000-0000-4000-8000-000000000001' and notes='') then
   raise exception 'Case owner edited another member observation';
 end if;
 delete from public.observations where id='41000000-0000-4000-8000-000000000001';
 if (select count(*) from public.observations where id='41000000-0000-4000-8000-000000000001') <> 1 then
   raise exception 'Case owner deleted another member observation';
 end if;
 if (select count(*) from public.observation_photos) <> 1 then raise exception 'Case member photo metadata not shared'; end if;
 if (select count(*) from storage.objects where bucket_id='observation-photos') <> 1 then raise exception 'Case member photo object not shared'; end if;
 if (select count(*) from public.gps_tracks) <> 0 then raise exception 'GPS track leaked to another account'; end if;
 if (select count(*) from public.attendance_events) <> 1
   or not exists (select 1 from public.attendance_events where user_id=auth.uid()) then
   raise exception 'Attendance events are not private to their owner';
 end if;
 if (select count(*) from public.sync_idempotency) <> 0 then raise exception 'Another account can read sync idempotency rows'; end if;
 if (select count(*) from public.sync_entity_snapshots) <> 0 then raise exception 'Another account can read sync snapshots'; end if;

 -- A case administrator is not the photo owner: shared read access must not
 -- silently grant deletion rights over another member's original photo.
 delete from public.observation_photos
 where id='81000000-0000-4000-8000-000000000001';
 if (select count(*) from public.observation_photos
     where id='81000000-0000-4000-8000-000000000001') <> 1 then
   raise exception 'A case administrator deleted another member photo metadata';
 end if;
 -- Storage protects direct table deletion with its own trigger before
 -- an RLS denial can be observed. Assert the effective DELETE policy instead.
 if not exists (
   select 1 from pg_policies
   where schemaname='storage' and tablename='objects'
     and policyname='observation_photo_objects_delete'
     and qual like '%is_project_member%'
     and qual like '%is_project_writable%'
     and qual like '%creator_user_id%'
 ) then
   raise exception 'Photo object delete policy is missing author, membership, or writable-case checks';
 end if;

 -- Even a case administrator cannot forge an object path under another
 -- account's user-id prefix.
 begin
   insert into storage.objects(id,bucket_id,name)
   values ('91000000-0000-4000-8000-000000000002','observation-photos',
     '11000000-0000-4000-8000-000000000001/41000000-0000-4000-8000-000000000001/forged.jpg');
   raise exception 'A case administrator forged a photo object owner path';
 exception when insufficient_privilege then null;
 end;
end $sync_test$;

-- The author can still edit their own observation.
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
update public.observations set notes='edited by author'
where id='41000000-0000-4000-8000-000000000001';
do $sync_test$ begin
 if not exists (select 1 from public.observations where id='41000000-0000-4000-8000-000000000001' and notes='edited by author') then
   raise exception 'Observation author cannot edit their own record';
 end if;
end $sync_test$;

-- Outsiders cannot see case observations or private photo objects.
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000003',true);
do $sync_test$ begin
 if (select count(*) from public.observations) <> 0 then raise exception 'Outsider can read case observations'; end if;
 if (select count(*) from storage.objects where bucket_id='observation-photos') <> 0 then raise exception 'Outsider can read photo objects'; end if;
 if (select count(*) from public.gps_track_points) <> 0 then raise exception 'Outsider can read GPS points'; end if;
 if (select count(*) from public.attendance_events) <> 0 then raise exception 'Outsider can read attendance events'; end if;
 if (select count(*) from public.sync_idempotency) <> 0 then raise exception 'Outsider can read sync idempotency rows'; end if;
 if (select count(*) from public.sync_entity_snapshots) <> 0 then raise exception 'Outsider can read sync snapshots'; end if;
end $sync_test$;
rollback;
