-- Return only approved accounts not currently active in this case.
-- The caller must already be an owner/admin of the requested case.
create or replace function public.list_available_case_accounts(p_project_id uuid)
returns table(user_id uuid, account_name text, nickname text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_project_admin(p_project_id) then
    raise exception 'Only case administrators can view available accounts';
  end if;
  return query
    select p.user_id, p.account_name, p.nickname
    from public.user_profiles p
    where p.approval_status = 'approved'
      and not exists (
        select 1 from public.project_members pm
        where pm.project_id = p_project_id
          and pm.user_id = p.user_id
          and pm.removed_at is null
      )
    order by lower(p.account_name);
end;
$$;
revoke all on function public.list_available_case_accounts(uuid) from public, anon;
grant execute on function public.list_available_case_accounts(uuid) to authenticated;
