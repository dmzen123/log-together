-- Delay weekly attendance checks by two full weeks after the case-creation week.
-- For each cohort week, inspect attendance from that Monday through the end of
-- the second following week (21 calendar days total). Run on the Monday after
-- that window closes, so same-week and next-week trips are both covered.
create or replace function public.run_weekly_attendance_gap_check()
returns integer
language plpgsql
security definer
set search_path = public
as $weekly_creator_check$
declare
  v_current_week_start date := date_trunc('week', now() at time zone 'Asia/Taipei')::date;
  v_cohort_week_start date := v_current_week_start - 21;
  v_cohort_week_end date := v_cohort_week_start + 6;
  v_attendance_start date := v_cohort_week_start;
  v_attendance_end date := v_cohort_week_start + 20;
  v_count integer;
begin
  delete from public.weekly_attendance_gaps where week_start = v_cohort_week_start;

  insert into public.weekly_attendance_gaps (
    week_start, project_id, project_name, project_start_date, project_end_date,
    member_user_id, member_nickname, checked_at
  )
  select
    v_cohort_week_start,
    p.id,
    p.name,
    v_attendance_start,
    v_attendance_end,
    p.creator_user_id,
    coalesce(nullif(up.nickname, ''), up.account_name),
    now()
  from public.projects p
  join public.user_profiles up
    on up.user_id = p.creator_user_id
   and up.approval_status = 'approved'
  where (p.created_at at time zone 'Asia/Taipei')::date
        between v_cohort_week_start and v_cohort_week_end
    and not exists (
      select 1
      from public.attendance_events a
      where a.user_id = p.creator_user_id
        and a.event_type = 'clock_in'
        and (a.recorded_at at time zone 'Asia/Taipei')::date
            between v_attendance_start and v_attendance_end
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
  v_current_week_start date := date_trunc('week', now() at time zone 'Asia/Taipei')::date;
  v_cohort_week_start date := v_current_week_start - 21;
begin
  if auth.uid() is null or not (
    public.is_platform_admin()
    or exists (
      select 1
      from public.project_members pm
      where pm.user_id = auth.uid()
        and pm.removed_at is null
        and exists (
          select 1
          from public.projects p
          where p.id = pm.project_id
            and public.is_project_admin(p.id)
        )
    )
  ) then
    raise exception 'Not authorized to view weekly attendance gaps' using errcode = '42501';
  end if;

  return query
  select
    g.project_id,
    g.project_name,
    g.project_start_date,
    g.project_end_date,
    g.member_user_id,
    g.member_nickname
  from public.weekly_attendance_gaps g
  where g.week_start = v_cohort_week_start
    and (
      public.is_platform_admin()
      or public.is_project_admin(g.project_id)
    )
  order by g.project_start_date desc, g.project_name, g.member_nickname;
end;
$weekly_creator_list$;

revoke all on function public.list_project_attendance_gaps() from public, anon;
grant execute on function public.list_project_attendance_gaps() to authenticated;

-- pg_cron schedules are UTC; 00:05 UTC is 08:05 in Taiwan.
do $schedule$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id
  from cron.job
  where jobname = 'log-together-weekly-attendance-gap-check'
  limit 1;

  if v_job_id is not null then
    perform cron.alter_job(v_job_id, schedule => '5 0 * * 1');
  end if;
end;
$schedule$;
