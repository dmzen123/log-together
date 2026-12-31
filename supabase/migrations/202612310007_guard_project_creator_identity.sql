-- Preserve the original creator identity of every case.
-- Case administrators may manage case content and membership, but cannot
-- transfer ownership by changing projects.creator_user_id.
create or replace function public.guard_project_creator_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.creator_user_id is distinct from old.creator_user_id then
    raise exception 'The original case creator cannot be changed';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_project_creator_identity on public.projects;
create trigger trg_guard_project_creator_identity
before update of creator_user_id on public.projects
for each row execute function public.guard_project_creator_identity();
