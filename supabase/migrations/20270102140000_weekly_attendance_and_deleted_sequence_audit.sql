-- Weekly attendance gap check: every run evaluates the previous Taiwan calendar week
-- (Monday through Sunday), independent of whether the member made survey observations.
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
  with week_window as (
    select
      (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 7) as week_start,
      (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 1) as week_end
  )
  select
    p.id,
    p.name,
    greatest(p.start_date, w.week_start),
    least(p.end_date, w.week_end),
    pm.user_id,
    coalesce(nullif(up.nickname, ''), up.account_name)
  from public.projects p
  join public.project_members pm
    on pm.project_id = p.id and pm.removed_at is null
  join public.user_profiles up
    on up.user_id = pm.user_id and up.approval_status = 'approved'
  cross join week_window w
  where (
    public.is_project_admin(p.id)
    or exists (
      select 1 from public.user_profiles me
      where me.user_id = auth.uid()
        and me.approval_status = 'approved'
        and me.role = 'system_admin'
    )
  )
  -- The case must have at least one scheduled day in the previous week.
  and p.start_date <= w.week_end
  and p.end_date >= w.week_start
  -- A member is flagged only when there was no clock-in on any scheduled
  -- project day that overlapped the previous week. Survey records are irrelevant.
  and not exists (
    select 1
    from public.attendance_events a
    where a.user_id = pm.user_id
      and a.event_type = 'clock_in'
      and (a.recorded_at at time zone 'Asia/Taipei')::date
          between greatest(p.start_date, w.week_start) and least(p.end_date, w.week_end)
  )
  order by p.start_date desc, p.name, up.nickname;
$$;

revoke all on function public.list_project_attendance_gaps() from public, anon;
grant execute on function public.list_project_attendance_gaps() to authenticated;

-- Persist a weekly snapshot so the Monday check is a scheduled operation,
-- not merely a live query when an administrator opens the page.
create table if not exists public.weekly_attendance_gaps (
  week_start date not null,
  project_id uuid not null,
  project_name text not null,
  project_start_date date not null,
  project_end_date date not null,
  member_user_id uuid not null,
  member_nickname text not null,
  checked_at timestamptz not null default now(),
  primary key (week_start, project_id, member_user_id)
);
revoke all on public.weekly_attendance_gaps from public, anon, authenticated;

create or replace function public.run_weekly_attendance_gap_check()
returns integer
language plpgsql
security definer
set search_path = public
as $weekly_check$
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
  select v_week_start, p.id, p.name, p.start_date, p.end_date, pm.user_id,
         coalesce(nullif(up.nickname, ''), up.account_name), now()
  from public.projects p
  join public.project_members pm on pm.project_id = p.id and pm.removed_at is null
  join public.user_profiles up on up.user_id = pm.user_id and up.approval_status = 'approved'
  where p.start_date <= v_week_end and p.end_date >= v_week_start
    and not exists (
      select 1 from public.attendance_events a
      where a.user_id = pm.user_id and a.event_type = 'clock_in'
        and (a.recorded_at at time zone 'Asia/Taipei')::date
            between greatest(p.start_date, v_week_start) and least(p.end_date, v_week_end)
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$weekly_check$;
revoke all on function public.run_weekly_attendance_gap_check() from public, anon, authenticated;

-- Read only the saved report for the previous Taiwan calendar week.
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
as $weekly_list$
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
         greatest(g.project_start_date, g.week_start),
         least(g.project_end_date, g.week_start + 6),
         g.member_user_id, g.member_nickname
  from public.weekly_attendance_gaps g
  where g.week_start = v_week_start
    and (
      public.is_platform_admin()
      or public.is_project_admin(g.project_id)
    )
  order by g.project_start_date desc, g.project_name, g.member_nickname;
end;
$weekly_list$;
revoke all on function public.list_project_attendance_gaps() from public, anon;
grant execute on function public.list_project_attendance_gaps() to authenticated;

-- Supabase pg_cron uses UTC; Monday 00:05 UTC is Monday 08:05 in Taiwan.
select cron.unschedule(jobid) from cron.job where jobname = 'log-together-weekly-attendance-gap-check';
select cron.schedule(
  'log-together-weekly-attendance-gap-check',
  '5 0 * * 1',
  'select public.run_weekly_attendance_gap_check();'
);

-- Include deleted observations in the sequence audit and expose their deletion time.
drop function if exists public.list_activity_sequence_audit(date, date, uuid);
create function public.list_activity_sequence_audit(
  p_start_date date default null,
  p_end_date date default null,
  p_user_id uuid default null
)
returns table (
  item_id uuid,
  user_id uuid,
  account_name text,
  nickname text,
  item_type text,
  item_label text,
  recorded_at timestamptz,
  device_id text,
  device_sequence_no bigint,
  deleted_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only approved platform administrators may view activity sequence audit'
      using errcode = '42501';
  end if;
  return query
  select activity.item_id, activity.user_id, up.account_name, up.nickname,
         activity.item_type, activity.item_label, activity.recorded_at,
         activity.device_id, activity.device_sequence_no, activity.deleted_at
  from (
    select o.id as item_id, o.creator_user_id as user_id, 'observation'::text as item_type,
           case when o.deleted_at is null then o.species_name_snapshot
                else o.species_name_snapshot || '（已刪除）' end as item_label,
           o.observed_at as recorded_at, o.device_id, o.device_sequence_no, o.deleted_at
    from public.observations o
    where o.device_id is not null and o.device_sequence_no is not null
    union all
    select a.id, a.user_id, 'attendance'::text,
           case when a.event_type = 'clock_in' then '上班打卡' else '下班打卡' end,
           a.recorded_at, a.device_id, a.device_sequence_no, null::timestamptz
    from public.attendance_events a
    where a.device_id is not null and a.device_sequence_no is not null
  ) activity
  join public.user_profiles up on up.user_id = activity.user_id
  where (p_user_id is null or activity.user_id = p_user_id)
    and (p_start_date is null or (activity.recorded_at at time zone 'Asia/Taipei')::date >= p_start_date)
    and (p_end_date is null or (activity.recorded_at at time zone 'Asia/Taipei')::date <= p_end_date)
  order by activity.device_id, activity.device_sequence_no;
end;
$$;
revoke all on function public.list_activity_sequence_audit(date, date, uuid) from public, anon;
grant execute on function public.list_activity_sequence_audit(date, date, uuid) to authenticated;
