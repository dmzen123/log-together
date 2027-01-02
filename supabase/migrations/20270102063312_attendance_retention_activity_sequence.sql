-- Device-local activity sequence shared by observations and attendance events.
alter table public.observations
  add column if not exists device_id text,
  add column if not exists device_sequence_no bigint;
alter table public.attendance_events
  add column if not exists device_id text,
  add column if not exists device_sequence_no bigint;

create index if not exists idx_observations_device_sequence
  on public.observations(device_id, device_sequence_no)
  where device_id is not null and device_sequence_no is not null;
create index if not exists idx_attendance_device_sequence
  on public.attendance_events(device_id, device_sequence_no)
  where device_id is not null and device_sequence_no is not null;

-- Replace the earlier read RPC to include the sequence metadata.
drop function if exists public.list_all_attendance_events(date, date, uuid, integer, integer);
create function public.list_all_attendance_events(
  p_start_date date default null,
  p_end_date date default null,
  p_user_id uuid default null,
  p_limit integer default 500,
  p_offset integer default 0
)
returns table (
  event_id uuid,
  user_id uuid,
  account_name text,
  nickname text,
  event_type text,
  recorded_at timestamptz,
  latitude double precision,
  longitude double precision,
  accuracy_m double precision,
  device_id text,
  device_sequence_no bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only approved platform administrators may view all attendance events'
      using errcode = '42501';
  end if;
  if p_start_date is not null and p_end_date is not null and p_start_date > p_end_date then
    raise exception 'Start date must not be later than end date'
      using errcode = '22007';
  end if;
  return query
  select a.id, a.user_id, up.account_name, up.nickname, a.event_type, a.recorded_at,
         a.latitude, a.longitude, a.accuracy_m, a.device_id, a.device_sequence_no
  from public.attendance_events a
  join public.user_profiles up on up.user_id = a.user_id
  where (p_user_id is null or a.user_id = p_user_id)
    and (p_start_date is null or (a.recorded_at at time zone 'Asia/Taipei')::date >= p_start_date)
    and (p_end_date is null or (a.recorded_at at time zone 'Asia/Taipei')::date <= p_end_date)
  order by a.recorded_at desc, a.id desc
  limit greatest(1, least(coalesce(p_limit, 500), 1000))
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;
revoke all on function public.list_all_attendance_events(date, date, uuid, integer, integer) from public, anon;
grant execute on function public.list_all_attendance_events(date, date, uuid, integer, integer) to authenticated;

-- One cross-table, read-only audit feed. It exposes no data to ordinary users or case admins.
create or replace function public.list_activity_sequence_audit(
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
  device_sequence_no bigint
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
         activity.device_id, activity.device_sequence_no
  from (
    select o.id as item_id, o.creator_user_id as user_id, 'observation'::text as item_type,
           o.species_name_snapshot as item_label, o.observed_at as recorded_at,
           o.device_id, o.device_sequence_no
    from public.observations o
    where o.device_id is not null and o.device_sequence_no is not null
    union all
    select a.id, a.user_id, 'attendance'::text,
           case when a.event_type = 'clock_in' then '上班打卡' else '下班打卡' end,
           a.recorded_at, a.device_id, a.device_sequence_no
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

-- Only a system administrator may permanently delete cloud attendance history.
create or replace function public.delete_attendance_events_by_date(
  p_start_date date,
  p_end_date date
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted bigint;
begin
  if auth.uid() is null or not exists (
    select 1 from public.user_profiles
    where user_id = auth.uid() and role = 'system_admin' and approval_status = 'approved'
  ) then
    raise exception 'Only approved system administrators may delete cloud attendance history'
      using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
    raise exception 'A valid start and end date are required'
      using errcode = '22007';
  end if;
  delete from public.attendance_events
  where (recorded_at at time zone 'Asia/Taipei')::date between p_start_date and p_end_date;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function public.delete_attendance_events_by_date(date, date) from public, anon;
grant execute on function public.delete_attendance_events_by_date(date, date) to authenticated;
