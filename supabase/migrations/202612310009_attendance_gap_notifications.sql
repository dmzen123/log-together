-- Case managers can see a minimal warning when a member has synced survey data
-- within the case date range but has no clock-in event during that range.
create or replace function public.list_project_attendance_gaps()
returns table (
  project_id uuid,
  project_name text,
  start_date date,
  end_date date,
  member_user_id uuid,
  member_nickname text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    p.id,
    p.name,
    p.start_date,
    p.end_date,
    pm.user_id,
    coalesce(nullif(up.nickname, ''), up.account_name)
  from public.projects p
  join public.project_members pm
    on pm.project_id = p.id and pm.removed_at is null
  join public.user_profiles up
    on up.user_id = pm.user_id and up.approval_status = 'approved'
  where (
    public.is_project_admin(p.id)
    or exists (
      select 1 from public.user_profiles me
      where me.user_id = auth.uid()
        and me.approval_status = 'approved'
        and me.role = 'system_admin'
    )
  )
  and exists (
    select 1
    from public.observations o
    where o.project_id = p.id
      and o.creator_user_id = pm.user_id
      and o.deleted_at is null
      and (o.observed_at at time zone 'Asia/Taipei')::date between p.start_date and p.end_date
  )
  and not exists (
    select 1
    from public.attendance_events a
    where a.user_id = pm.user_id
      and a.event_type = 'clock_in'
      and (a.recorded_at at time zone 'Asia/Taipei')::date between p.start_date and p.end_date
  )
  order by p.start_date desc, p.name, up.nickname;
$$;

revoke all on function public.list_project_attendance_gaps() from public;
grant execute on function public.list_project_attendance_gaps() to authenticated;
