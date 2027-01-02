-- Disabled accounts cannot inspect profile data or update their nickname,
-- even while an already-issued JWT is still valid. System admins retain the
-- ability to manage disabled accounts.
begin;

insert into auth.users(id, email) values
  ('14000000-0000-4000-8000-000000000001', 'profile-owner@test.invalid'),
  ('14000000-0000-4000-8000-000000000002', 'profile-member@test.invalid'),
  ('14000000-0000-4000-8000-000000000003', 'profile-disabled@test.invalid'),
  ('14000000-0000-4000-8000-000000000004', 'profile-system-admin@test.invalid');

insert into public.user_profiles(user_id, account_name, nickname, role, approval_status) values
  ('14000000-0000-4000-8000-000000000001', 'profile_owner', 'Owner', 'member', 'approved'),
  ('14000000-0000-4000-8000-000000000002', 'profile_member', 'Member', 'member', 'approved'),
  ('14000000-0000-4000-8000-000000000003', 'profile_disabled', 'Disabled', 'member', 'approved'),
  ('14000000-0000-4000-8000-000000000004', 'profile_system_admin', 'System Admin', 'system_admin', 'approved');

set local role authenticated;
select set_config('request.jwt.claim.sub', '14000000-0000-4000-8000-000000000001', true);
insert into public.projects(id, name, start_date, end_date, creator_user_id)
values ('24000000-0000-4000-8000-000000000001', 'Profile visibility test', '2026-12-01', '2026-12-02', '14000000-0000-4000-8000-000000000001');
select public.add_project_member('24000000-0000-4000-8000-000000000001', 'profile_member', 'member');
select public.add_project_member('24000000-0000-4000-8000-000000000001', 'profile_disabled', 'member');

reset role;
select set_config('request.jwt.claim.sub', '', true);
update public.user_profiles
set approval_status = 'disabled'
where user_id = '14000000-0000-4000-8000-000000000003';

set local role authenticated;
select set_config('request.jwt.claim.sub', '14000000-0000-4000-8000-000000000002', true);
do $profile$
declare affected integer;
begin
  if not exists (select 1 from public.user_profiles where user_id = '14000000-0000-4000-8000-000000000001') then
    raise exception 'Approved case member cannot view an approved colleague profile';
  end if;
  if exists (select 1 from public.user_profiles where user_id = '14000000-0000-4000-8000-000000000003') then
    raise exception 'Approved case member can view a disabled colleague profile';
  end if;
end
$profile$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '14000000-0000-4000-8000-000000000003', true);
do $profile$
declare affected integer;
begin
  if public.can_view_user_profile('14000000-0000-4000-8000-000000000003') then
    raise exception 'Disabled account can still pass profile visibility check';
  end if;
  if (select count(*) from public.user_profiles) <> 0 then
    raise exception 'Disabled account can still read user profiles';
  end if;
  update public.user_profiles set nickname = 'Changed while disabled'
  where user_id = auth.uid();
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'Disabled account can still update its own nickname';
  end if;
end
$profile$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '14000000-0000-4000-8000-000000000004', true);
do $profile$
begin
  if not exists (select 1 from public.user_profiles where user_id = '14000000-0000-4000-8000-000000000003') then
    raise exception 'System administrator cannot inspect disabled account profile';
  end if;
end
$profile$;

rollback;
