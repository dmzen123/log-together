-- The user has no planned trip dates: weekly attendance checks are based on
-- projects created in the previous Taiwan calendar week, and their creators.
create or replace function public.run_weekly_attendance_gap_check()
returns integer
language plpgsql
security definer
set search_path = public
as $weekly_creator_check$
declare
  v_week_start date := (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 7);
  v_week_end date := (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 1);
  v_count integer;
begin
  delete from public.weekly_attendance_gaps where week_start = v_week_start;
  insert into public.weekly_attendance_gaps (
    week_start, project_id, project_name, project_start_date, project_end_date,
    member_user_id, member_nickname, checked_at
  )
  select v_week_start, p.id, p.name,
         (p.created_at at time zone 'Asia/Taipei')::date,
         (p.created_at at time zone 'Asia/Taipei')::date,
         p.creator_user_id,
         coalesce(nullif(up.nickname, ''), up.account_name),
         now()
  from public.projects p
  join public.user_profiles up
    on up.user_id = p.creator_user_id and up.approval_status = 'approved'
  where (p.created_at at time zone 'Asia/Taipei')::date between v_week_start and v_week_end
    and not exists (
      select 1 from public.attendance_events a
      where a.user_id = p.creator_user_id
        and a.event_type = 'clock_in'
        and (a.recorded_at at time zone 'Asia/Taipei')::date between v_week_start and v_week_end
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$weekly_creator_check$;
revoke all on function public.run_weekly_attendance_gap_check() from public, anon, authenticated;

create or replace function public.list_project_attendance_gaps()
returns table (
  project_id uuid,
  project_name text,
  start_date date,
  end_date date,
  member_user_id uuid,
  member_nickname text
)
language plpgsql
stable
security definer
set search_path = public
as $weekly_creator_list$
declare
  v_week_start date := (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 7);
begin
  if auth.uid() is null or not (
    public.is_platform_admin()
    or exists (
      select 1 from public.project_members pm
      where pm.user_id = auth.uid() and pm.removed_at is null
        and exists (
          select 1 from public.projects p
          where p.id = pm.project_id and public.is_project_admin(p.id)
        )
    )
  ) then
    raise exception 'Not authorized to view weekly attendance gaps' using errcode = '42501';
  end if;
  return query
  select g.project_id, g.project_name,
         g.project_start_date, g.project_end_date,
         g.member_user_id, g.member_nickname
  from public.weekly_attendance_gaps g
  where g.week_start = v_week_start
    and (
      public.is_platform_admin()
      or public.is_project_admin(g.project_id)
    )
  order by g.project_start_date desc, g.project_name, g.member_nickname;
end;
$weekly_creator_list$;
revoke all on function public.list_project_attendance_gaps() from public, anon;
grant execute on function public.list_project_attendance_gaps() to authenticated;
