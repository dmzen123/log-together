-- Verify approved users can read the shared species list, but only admins can change it.
begin;
insert into auth.users(id,email) values
 ('12000000-0000-4000-8000-000000000001','catalog-admin@test.invalid'),
 ('12000000-0000-4000-8000-000000000002','catalog-member@test.invalid');
insert into public.user_profiles(user_id,account_name,nickname,role,approval_status) values
 ('12000000-0000-4000-8000-000000000001','catalogadmin','Catalog Admin','system_admin','approved'),
 ('12000000-0000-4000-8000-000000000002','catalogmember','Catalog Member','member','approved');

set local role authenticated;
select set_config('request.jwt.claim.sub','12000000-0000-4000-8000-000000000001',true);
insert into public.species_catalog(id,common_name,scientific_name,class_name,order_name,family)
values ('22000000-0000-4000-8000-000000000001','測試物種','Test species','鳥綱','雀形目','測試科');

insert into public.species_catalog(common_name) values ('Example Species');
do $catalog_test$ begin
  begin
    insert into public.species_catalog(common_name) values (' example species ');
    raise exception 'Case/whitespace duplicate species name was accepted';
  exception when unique_violation then null;
  end;
end $catalog_test$;

set local role authenticated;
select set_config('request.jwt.claim.sub','12000000-0000-4000-8000-000000000002',true);
do $catalog_test$ begin
  if (select count(*) from public.species_catalog where common_name='測試物種') <> 1 then
    raise exception 'Approved member cannot read the shared species catalog';
  end if;
  begin
    insert into public.species_catalog(common_name) values ('一般成員不可新增');
    raise exception 'Non-admin inserted a species catalog row';
  exception when insufficient_privilege then null;
  end;
  update public.species_catalog set common_name='一般成員不可修改'
    where id='22000000-0000-4000-8000-000000000001';
  if not exists (select 1 from public.species_catalog where common_name='測試物種') then
    raise exception 'Non-admin modified a species catalog row';
  end if;
  delete from public.species_catalog where id='22000000-0000-4000-8000-000000000001';
  if not exists (select 1 from public.species_catalog where common_name='測試物種') then
    raise exception 'Non-admin deleted a species catalog row';
  end if;
end $catalog_test$;

set local role authenticated;
select set_config('request.jwt.claim.sub','12000000-0000-4000-8000-000000000001',true);
update public.species_catalog set scientific_name='Test species updated'
where id='22000000-0000-4000-8000-000000000001';
do $catalog_test$ begin
  if not exists (select 1 from public.species_catalog where scientific_name='Test species updated') then
    raise exception 'Admin cannot update the shared species catalog';
  end if;
end $catalog_test$;
rollback;
