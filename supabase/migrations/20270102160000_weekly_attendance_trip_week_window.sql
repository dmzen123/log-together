-- Weekly attendance checks infer the target trip week from case creation/sync time.
-- Cases created Friday-Sunday before the target week, or Monday morning
-- (through 12:00 Taiwan time) in the target week, are checked after that week ends.
create or replace function public.run_weekly_attendance_gap_check()
returns integer
language plpgsql
security definer
set search_path = public
as $weekly_creator_check$
declare
  v_week_start date := (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 7);
  v_week_end date := (date_trunc('week', now() at time zone 'Asia/Taipei')::date - 1);
  v_candidate_start timestamp := (v_week_start - 3)::timestamp;
  v_candidate_end timestamp := v_week_start::timestamp + interval '12 hours';
  v_count integer;
begin
  delete from public.weekly_attendance_gaps where week_start = v_week_start;
  insert into public.weekly_attendance_gaps (
    week_start, project_id, project_name, project_start_date, project_end_date,
    member_user_id, member_nickname, checked_at
  )
  select v_week_start, p.id, p.name,
         v_week_start,
         v_week_end,
         p.creator_user_id,
         coalesce(nullif(up.nickname, ''), up.account_name),
         now()
  from public.projects p
  join public.user_profiles up
    on up.user_id = p.creator_user_id and up.approval_status = 'approved'
  where (p.created_at at time zone 'Asia/Taipei') >= v_candidate_start
    and (p.created_at at time zone 'Asia/Taipei') < v_candidate_end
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

-- Run at 12:05 Taiwan time each Monday so Monday-morning cases are included
-- in the candidate window for the target week.
select cron.alter_job(2, '5 4 * * 1');
