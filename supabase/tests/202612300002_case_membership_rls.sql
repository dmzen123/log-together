-- Integration smoke tests for the case membership RLS migration.
begin;
insert into auth.users(id, email) values
  ('10000000-0000-4000-8000-000000000001', 'owner@test.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'admin@test.invalid'),
  ('10000000-0000-4000-8000-000000000003', 'member@test.invalid'),
  ('10000000-0000-4000-8000-000000000004', 'outsider@test.invalid');
insert into public.user_profiles(user_id, account_name, nickname, role, approval_status) values
  ('10000000-0000-4000-8000-000000000001', 'owner', 'Owner', 'member', 'approved'),
  ('10000000-0000-4000-8000-000000000002', 'admin', 'Admin', 'member', 'approved'),
  ('10000000-0000-4000-8000-000000000003', 'member', 'Member', 'member', 'approved'),
  ('10000000-0000-4000-8000-000000000004', 'outsider', 'Outsider', 'member', 'approved');

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
insert into public.projects(id, name, start_date, end_date, creator_user_id)
values ('20000000-0000-4000-8000-000000000001', 'RLS test case', '2026-12-01', '2026-12-02', '10000000-0000-4000-8000-000000000001');
select public.add_project_member('20000000-0000-4000-8000-000000000001', 'admin', 'admin');
select public.add_project_member('20000000-0000-4000-8000-000000000001', 'member', 'member');
insert into public.zones(id, project_id, name) values
('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Zone 1');

-- A regular member can see the case and colleagues, but cannot manage zones.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
do $$ begin
  if (select count(*) from public.projects) <> 1 then raise exception 'Case member cannot read their case'; end if;
  if not exists (select 1 from public.user_profiles where user_id = '10000000-0000-4000-8000-000000000002') then raise exception 'Case member cannot read colleague nickname'; end if;
end $$;
insert into public.observations(id, project_id, zone_id, creator_user_id, species_name_snapshot, count_value, observed_at)
values ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'Test species', 1, now());

-- A case admin can manage zones but cannot edit another member's record.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
update public.zones set name = 'Renamed zone' where id = '30000000-0000-4000-8000-000000000001';
do $case$ begin
  begin
    update public.project_members set membership_role = 'owner'
      where project_id = '20000000-0000-4000-8000-000000000001' and user_id = '10000000-0000-4000-8000-000000000002';
    raise exception 'A case admin promoted themselves to owner';
  exception when raise_exception then
    if sqlerrm = 'A case admin promoted themselves to owner' then raise; end if;
  end;
  begin
    insert into public.project_members(project_id, user_id, membership_role)
      values ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004', 'owner');
    raise exception 'A case admin created a second owner';
  exception when raise_exception then
    if sqlerrm = 'A case admin created a second owner' then raise; end if;
  end;
  begin
    update public.projects
      set creator_user_id = '10000000-0000-4000-8000-000000000002'
      where id = '20000000-0000-4000-8000-000000000001';
    raise exception 'A case admin transferred the original creator identity';
  exception when raise_exception then
    if sqlerrm = 'A case admin transferred the original creator identity' then raise; end if;
  end;
end $case$;

do $$ declare affected integer; begin
  update public.observations set notes = 'unauthorized' where id = '40000000-0000-4000-8000-000000000001';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'Case admin modified another member record'; end if;
end $$;

-- The original author can update their own record.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
update public.observations set notes = 'author edit' where id = '40000000-0000-4000-8000-000000000001';
-- Completed cases are read-only until a case administrator reopens them.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
update public.projects set status = '已完成' where id = '20000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
do $case$ declare affected integer; begin
  update public.observations set notes = 'must be blocked' where id = '40000000-0000-4000-8000-000000000001';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'Completed case allowed observation edits'; end if;
end $case$;
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
update public.projects set status = '進行中' where id = '20000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
update public.observations set notes = 'author edit after reopen' where id = '40000000-0000-4000-8000-000000000001';


-- A non-member sees no case data.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000004', true);
do $$ begin
  if (select count(*) from public.projects) <> 0 then raise exception 'Non-member can see a case'; end if;
  if (select count(*) from public.observations) <> 0 then raise exception 'Non-member can see case observations'; end if;
end $$;

-- A zone containing observations cannot be deleted.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$ begin
  begin
    delete from public.zones where id = '30000000-0000-4000-8000-000000000001';
    raise exception 'Zone with observations was deleted';
  exception when foreign_key_violation then null;
  end;
end $$;
rollback;
