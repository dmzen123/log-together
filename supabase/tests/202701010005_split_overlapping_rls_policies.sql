begin;
do $test$
declare overlap_count integer;
begin
  select count(*) into overlap_count
  from (
    select tablename, cmd, roles
    from pg_policies
    where schemaname = 'public' and permissive = 'PERMISSIVE'
    group by tablename, cmd, roles
    having count(*) > 1
  ) overlaps;
  if overlap_count > 0 then
    raise exception 'Found % overlapping permissive policy groups', overlap_count;
  end if;
end;
$test$;
rollback;
