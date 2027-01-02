create or replace function public.guard_project_owner_membership()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_project_exists boolean;
begin
  if tg_op = 'INSERT' then
    if new.membership_role = 'owner' then
      select creator_user_id into v_project_exists
      from public.projects
      where id = new.project_id;
      if new.user_id is distinct from (select creator_user_id from public.projects where id = new.project_id) then
        raise exception 'Only the original case creator can be owner';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.membership_role = 'owner' then
      -- Keep the owner protected while the case exists. When the parent
      -- project is being deleted, its FK cascade removes this membership;
      -- allow that cascade so an empty case can be deleted as a whole.
      if exists (select 1 from public.projects where id = old.project_id) then
        raise exception 'The case owner membership cannot be removed';
      end if;
    end if;
    return old;
  end if;

  if old.membership_role = 'owner' and (new.membership_role <> 'owner' or new.removed_at is not null) then
    raise exception 'The case owner membership cannot be changed or deactivated';
  end if;
  if old.membership_role <> 'owner' and new.membership_role = 'owner' then
    raise exception 'Only the original case creator can be owner';
  end if;
  if new.project_id <> old.project_id or new.user_id <> old.user_id then
    raise exception 'Project membership identity cannot be changed';
  end if;
  return new;
end;
$function$;