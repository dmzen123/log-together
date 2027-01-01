-- Prevent direct RPC calls from revealing whether an arbitrary case is writable.
-- RLS policies already pair this helper with membership/admin checks; enforcing
-- the same boundary inside the SECURITY DEFINER function makes it safe on its own.
create or replace function public.is_project_writable(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select public.is_approved_account()
    and public.is_project_member(p_project_id)
    and exists (
      select 1
      from public.projects p
      where p.id = p_project_id
        and p.status = '進行中'
        and p.archived_at is null
    );
$function$;
