-- System administrators may read the complete attendance history across accounts.
-- The base attendance_events table remains owner-only under RLS; this RPC is the
-- sole cross-account read path and returns no write capability.
create or replace function public.list_all_attendance_events(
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
  accuracy_m double precision
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_system_admin() then
    raise exception 'Only approved system administrators may view all attendance events'
      using errcode = '42501';
  end if;

  if p_start_date is not null and p_end_date is not null and p_start_date > p_end_date then
    raise exception 'Start date must not be later than end date'
      using errcode = '22007';
  end if;

  return query
  select
    a.id,
    a.user_id,
    up.account_name,
    up.nickname,
    a.event_type,
    a.recorded_at,
    a.latitude,
    a.longitude,
    a.accuracy_m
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
