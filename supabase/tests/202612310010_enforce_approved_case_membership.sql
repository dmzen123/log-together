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
end
$$;

rollback;
