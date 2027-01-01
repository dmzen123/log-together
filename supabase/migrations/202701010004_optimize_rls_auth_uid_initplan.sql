-- Cache auth.uid() once per statement in RLS expressions instead of per row.
-- This preserves the policy predicates and access boundaries while avoiding
-- repeated auth context evaluation on large scans.
do $migration$
declare
  policy_row record;
  using_clause text;
  check_clause text;
begin
  for policy_row in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (
        coalesce(qual, '') like '%auth.uid()%'
        or coalesce(with_check, '') like '%auth.uid()%'
      )
  loop
    using_clause := case
      when policy_row.qual is null then null
      else replace(policy_row.qual, 'auth.uid()', '(select auth.uid())')
    end;
    check_clause := case
      when policy_row.with_check is null then null
      else replace(policy_row.with_check, 'auth.uid()', '(select auth.uid())')
    end;

    execute format(
      'alter policy %I on %I.%I%s%s',
      policy_row.policyname,
      policy_row.schemaname,
      policy_row.tablename,
      case when using_clause is not null
        then format(' using (%s)', using_clause) else '' end,
      case when check_clause is not null
        then format(' with check (%s)', check_clause) else '' end
    );
  end loop;
end;
$migration$;
