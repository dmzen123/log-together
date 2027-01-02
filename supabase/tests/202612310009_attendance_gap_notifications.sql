-- Only case managers/system admins receive missing-attendance warnings.
begin;
insert into auth.users(id,email) values
 ('13000000-0000-4000-8000-000000000001','attendance-owner@test.invalid'),
 ('13000000-0000-4000-8000-000000000002','attendance-member@test.invalid'),
 ('13000000-0000-4000-8000-000000000003','attendance-outsider@test.invalid');
insert into public.user_profiles(user_id,account_name,nickname,role,approval_status) values
 ('13000000-0000-4000-8000-000000000001','attowner','Case Owner','member','approved'),
 ('13000000-0000-4000-8000-000000000002','attmember','Field Member','member','approved'),
 ('13000000-0000-4000-8000-000000000003','attoutsider','Outsider','member','approved');

set local role authenticated;
select set_config('request.jwt.claim.sub','13000000-0000-4000-8000-000000000001',true);
insert into public.projects(id,name,start_date,end_date,creator_user_id)
values ('23000000-0000-4000-8000-000000000001','1151230-1231 測試案件','2026-12-30','2026-12-31','13000000-0000-4000-8000-000000000001');
select public.add_project_member('23000000-0000-4000-8000-000000000001','attmember','member');
insert into public.zones(id,project_id,name)
values ('33000000-0000-4000-8000-000000000001','23000000-0000-4000-8000-000000000001','調查區');

set local role authenticated;
select set_config('request.jwt.claim.sub','13000000-0000-4000-8000-000000000002',true);
insert into public.observations(id,project_id,zone_id,creator_user_id,species_name_snapshot,count_value,observed_at)
values ('43000000-0000-4000-8000-000000000001','23000000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000002','測試物種',1,'2026-12-30 04:00:00+00');

do $attendance_test$ begin
  if (select count(*) from public.list_project_attendance_gaps()) <> 0 then
    raise exception 'A regular member can inspect case attendance gaps';
  end if;
end $attendance_test$;

set local role authenticated;
select set_config('request.jwt.claim.sub','13000000-0000-4000-8000-000000000001',true);
do $attendance_test$ begin
  if (select count(*) from public.list_project_attendance_gaps()) <> 1
    or not exists (select 1 from public.list_project_attendance_gaps() where member_user_id='13000000-0000-4000-8000-000000000002' and member_nickname='Field Member') then
    raise exception 'Case manager did not receive the missing-attendance warning';
  end if;
end $attendance_test$;

set local role authenticated;
select set_config('request.jwt.claim.sub','13000000-0000-4000-8000-000000000003',true);
do $attendance_test$ begin
  if (select count(*) from public.list_project_attendance_gaps()) <> 0 then
    raise exception 'Outsider can inspect another case attendance gaps';
  end if;
end $attendance_test$;

set local role authenticated;
select set_config('request.jwt.claim.sub','13000000-0000-4000-8000-000000000002',true);
insert into public.attendance_events(id,user_id,event_type,recorded_at)
values ('73000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000002','clock_in','2026-12-30 03:00:00+00');
set local role authenticated;
select set_config('request.jwt.claim.sub','13000000-0000-4000-8000-000000000001',true);
do $attendance_test$ begin
  if (select count(*) from public.list_project_attendance_gaps()) <> 0 then
    raise exception 'Attendance warning remains after member clock-in was synced';
  end if;
end $attendance_test$;
rollback;
