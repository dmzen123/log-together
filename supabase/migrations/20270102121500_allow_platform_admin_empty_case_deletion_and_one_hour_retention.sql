-- One-hour observation retention and platform-admin access to empty-case deletion.
-- Keep case deletion restricted to project admins or approved platform admins.
drop policy if exists projects_delete_admins on public.projects;
create policy projects_delete_admins on public.projects
for delete to authenticated
using (public.is_project_admin(id) or public.is_platform_admin());

-- Platform admins need to see projects and observations to verify that a case is empty.
drop policy if exists projects_select_members on public.projects;
create policy projects_select_members on public.projects
for select to authenticated
using (public.is_project_member(id) or public.is_platform_admin());

drop policy if exists observations_select_members on public.observations;
create policy observations_select_members on public.observations
for select to authenticated
using (public.is_project_member(project_id) or public.is_platform_admin());
