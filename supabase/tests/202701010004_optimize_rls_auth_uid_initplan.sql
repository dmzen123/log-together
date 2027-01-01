begin;

do $test$
declare
  remaining_count integer;
begin
  select count(*) into remaining_count
  from pg_policies
  where schemaname = 'public'
    and (
      position('auth.uid()' in replace(coalesce(qual, ''), '( SELECT auth.uid() AS uid)', '')) > 0
      or position('auth.uid()' in replace(coalesce(with_check, ''), '( SELECT auth.uid() AS uid)', '')) > 0
    );

  if remaining_count > 0 then
    raise exception 'Found % public RLS policies still using row-by-row auth.uid()', remaining_count;
  end if;
end;
$test$;

rollback;
