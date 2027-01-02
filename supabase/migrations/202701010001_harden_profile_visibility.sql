-- Profile visibility must honor the current account approval state.
-- Keep system administrators able to inspect disabled/pending accounts for
-- account management, while ordinary case members see only approved colleagues.
create or replace function public.can_view_user_profile(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_approved_account() and (
    p_user_id = auth.uid()
    or public.is_system_admin()
    or exists (
      select 1
      from public.project_members mine
      join public.project_members theirs on theirs.project_id = mine.project_id
      join public.user_profiles target on target.user_id = theirs.user_id
      where mine.user_id = auth.uid()
        and mine.removed_at is null
        and theirs.user_id = p_user_id
        and theirs.removed_at is null
        and target.approval_status = 'approved'
    )
  );
$$;

revoke all on function public.can_view_user_profile(uuid) from public;
grant execute on function public.can_view_user_profile(uuid) to authenticated;

drop policy if exists "profile update self nickname only" on public.user_profiles;
create policy "profile update self nickname only"
on public.user_profiles for update to authenticated
using (public.is_approved_account() and user_id = auth.uid())
with check (public.is_approved_account() and user_id = auth.uid());
