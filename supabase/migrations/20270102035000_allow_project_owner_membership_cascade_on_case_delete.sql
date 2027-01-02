create or replace function public.guard_project_owner_membership()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_creator_user_id uuid;
begin
  if tg_op = 'INSERT' then
    if new.membership_role = 'owner' then
      select creator_user_id into v_creator_user_id
      from public.projects
      where id = new.project_id;
      if new.user_id is distinct from v_creator_user_id then
        raise exception 'Only the original case creator can be owner';
      end if;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.membership_role = 'owner' then
      -- Keep the owner protected while the case exists. During the parent
      -- project's FK cascade, the project row is already absent.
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