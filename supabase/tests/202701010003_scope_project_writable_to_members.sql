begin;

do $test$
declare
  v_definition text;
begin
  select pg_get_functiondef('public.is_project_writable(uuid)'::regprocedure)
    into v_definition;

  if position('public.is_approved_account()' in v_definition) = 0 then
    raise exception 'is_project_writable must require an approved account';
  end if;

  if position('public.is_project_member(p_project_id)' in v_definition) = 0 then
    raise exception 'is_project_writable must require case membership';
  end if;

  if public.is_project_writable('00000000-0000-0000-0000-000000000000'::uuid) then
    raise exception 'Unauthenticated or non-member access unexpectedly returned writable';
  end if;
end;
$test$;

rollback;
