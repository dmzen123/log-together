-- Secure account autocomplete for assigning members to local-first cases.
-- Exposes only approved account identifiers/nicknames, and only for prefix matches.
create or replace function public.search_approved_case_accounts(p_query text)
returns table(user_id uuid, account_name text, nickname text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query text := lower(btrim(coalesce(p_query, '')));
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if not exists (
    select 1 from public.user_profiles me
    where me.user_id = auth.uid() and me.approval_status = 'approved'
  ) then
    raise exception 'Approved account required';
  end if;
  if length(v_query) < 1 then
    return;
  end if;
  return query
    select p.user_id, p.account_name, p.nickname
    from public.user_profiles p
    where p.approval_status = 'approved'
      and (
        lower(p.account_name) like v_query || '%'
        or lower(p.nickname) like v_query || '%'
      )
    order by lower(p.account_name)
    limit 20;
end;
$$;
revoke all on function public.search_approved_case_accounts(text) from public, anon;
grant execute on function public.search_approved_case_accounts(text) to authenticated;
