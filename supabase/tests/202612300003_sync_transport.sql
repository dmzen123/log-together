-- Smoke tests for cloud sync tables, storage access and GPS point ownership.
begin;
insert into auth.users(id,email) values
 ('11000000-0000-4000-8000-000000000001','sync-owner@test.invalid'),
 ('11000000-0000-4000-8000-000000000002','sync-member@test.invalid'),
 ('11000000-0000-4000-8000-000000000003','sync-outsider@test.invalid');
insert into public.user_profiles(user_id,account_name,nickname,role,approval_status) values
 ('11000000-0000-4000-8000-000000000001','syncowner','Sync Owner','member','approved'),
 ('11000000-0000-4000-8000-000000000002','syncmember','Sync Member','member','approved'),
 ('11000000-0000-4000-8000-000000000003','syncoutsider','Sync Outsider','member','approved');

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
insert into public.projects(id,name,start_date,end_date,creator_user_id)
values ('21000000-0000-4000-8000-000000000001','Sync test case','2026-12-30','2026-12-30','11000000-0000-4000-8000-000000000001');
select public.add_project_member('21000000-0000-4000-8000-000000000001','syncmember','member');
insert into public.zones(id,project_id,name)
values ('31000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001','Sync zone');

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
insert into public.observation_photos(id,observation_id,object_key,mime_type,file_size_bytes)
values ('81000000-0000-4000-8000-000000000001','41000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000002/41000000-0000-4000-8000-000000000001/81000000-0000-4000-8000-000000000001.jpg','image/jpeg',1024);
insert into storage.objects(id,bucket_id,name)
values ('91000000-0000-4000-8000-000000000001','observation-photos','11000000-0000-4000-8000-000000000002/41000000-0000-4000-8000-000000000001/81000000-0000-4000-8000-000000000001.jpg');
insert into public.sync_idempotency(idempotency_key,user_id,entity_type,entity_id)
values ('sync-test-key','11000000-0000-4000-8000-000000000002','gps_track','51000000-0000-4000-8000-000000000001');
insert into public.sync_entity_snapshots(owner_user_id,entity_type,entity_id,payload_json)
values ('11000000-0000-4000-8000-000000000002','gps_track','51000000-0000-4000-8000-000000000001','{"name":"Field walk"}');

-- Case owner can read the member's photo and its private Storage object.
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
do $$ begin
 if (select count(*) from public.observation_photos) <> 1 then raise exception 'Case member photo metadata not shared'; end if;
 if (select count(*) from storage.objects where bucket_id='observation-photos') <> 1 then raise exception 'Case member photo object not shared'; end if;
 if (select count(*) from public.gps_tracks) <> 0 then raise exception 'GPS track leaked to another account'; end if;
end $$;

-- Outsiders cannot see case observations or private photo objects.
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000003',true);
do $$ begin
 if (select count(*) from public.observations) <> 0 then raise exception 'Outsider can read case observations'; end if;
 if (select count(*) from storage.objects where bucket_id='observation-photos') <> 0 then raise exception 'Outsider can read photo objects'; end if;
 if (select count(*) from public.gps_track_points) <> 0 then raise exception 'Outsider can read GPS points'; end if;
end $$;
rollback;
