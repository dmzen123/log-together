-- Disabled or pending accounts must lose case access immediately, even while an
-- already-issued access token remains valid. Membership alone is not sufficient.
create or replace function public.is_project_member(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members pm
    join public.user_profiles up on up.user_id = pm.user_id
    where pm.project_id = p_project_id
      and pm.user_id = auth.uid()
      and pm.removed_at is null
      and up.approval_status = 'approved'
  );
$$;

create or replace function public.is_project_admin(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.project_members pm
    join public.user_profiles up on up.user_id = pm.user_id
    where pm.project_id = p_project_id
      and pm.user_id = auth.uid()
      and pm.removed_at is null
      and pm.membership_role in ('owner', 'admin')
      and up.approval_status = 'approved'
  );
$$;

revoke all on function public.is_project_member(uuid) from public;
revoke all on function public.is_project_admin(uuid) from public;
grant execute on function public.is_project_member(uuid) to authenticated;
grant execute on function public.is_project_admin(uuid) to authenticated;
