-- Capture the time an event first reaches the cloud separately from the
-- device-entered event time. Existing historical rows remain NULL because
-- their true server receipt time cannot be reconstructed.
alter table public.activity_sequence_audit_events
  add column if not exists server_received_at timestamptz;

create or replace function public.capture_observation_sequence_audit()
returns trigger language plpgsql security definer set search_path = public
as $capture_observation_v2$
begin
  if new.device_id is not null and new.device_sequence_no is not null then
    insert into public.activity_sequence_audit_events (
      item_id, user_id, item_type, item_label, recorded_at,
      device_id, device_sequence_no, deleted_at, server_received_at
    ) values (
      new.id, new.creator_user_id, 'observation', new.species_name_snapshot,
      new.observed_at, new.device_id, new.device_sequence_no, new.deleted_at, now()
    )
    on conflict (item_id) do update
      set item_label = excluded.item_label,
          deleted_at = coalesce(excluded.deleted_at, public.activity_sequence_audit_events.deleted_at),
          server_received_at = coalesce(public.activity_sequence_audit_events.server_received_at, excluded.server_received_at);
  end if;
  return new;
end;
$capture_observation_v2$;

create or replace function public.capture_attendance_sequence_audit()
returns trigger language plpgsql security definer set search_path = public
as $capture_attendance_v2$
begin
  if new.device_id is not null and new.device_sequence_no is not null then
    insert into public.activity_sequence_audit_events (
      item_id, user_id, item_type, item_label, recorded_at,
      device_id, device_sequence_no, server_received_at
    ) values (
      new.id, new.user_id, 'attendance',
      case when new.event_type = 'clock_in' then '上班打卡' else '下班打卡' end,
      new.recorded_at, new.device_id, new.device_sequence_no, now()
    )
    on conflict (item_id) do nothing;
  end if;
  return new;
end;
$capture_attendance_v2$;

create or replace function public.record_activity_sequence_audit(
  p_item_id uuid,
  p_item_type text,
  p_item_label text,
  p_recorded_at timestamptz,
  p_device_id text,
  p_device_sequence_no bigint,
  p_deleted_at timestamptz default null
)
returns void
language plpgsql security definer set search_path = public
as $record_sequence_v2$
begin
  if auth.uid() is null or p_item_type <> 'observation'
     or p_item_id is null or p_recorded_at is null
     or nullif(p_device_id, '') is null or p_device_sequence_no is null
     or p_device_sequence_no <= 0 then
    raise exception 'Invalid activity sequence audit event' using errcode = '22023';
  end if;
  insert into public.activity_sequence_audit_events (
    item_id, user_id, item_type, item_label, recorded_at,
    device_id, device_sequence_no, deleted_at, server_received_at
  ) values (
    p_item_id, auth.uid(), p_item_type, coalesce(nullif(p_item_label, ''), '物種紀錄'),
    p_recorded_at, p_device_id, p_device_sequence_no, p_deleted_at, now()
  )
  on conflict (item_id) do update
    set item_label = excluded.item_label,
        deleted_at = coalesce(excluded.deleted_at, public.activity_sequence_audit_events.deleted_at),
        server_received_at = coalesce(public.activity_sequence_audit_events.server_received_at, excluded.server_received_at)
    where public.activity_sequence_audit_events.user_id = auth.uid();
end;
$record_sequence_v2$;

drop function if exists public.list_activity_sequence_audit(date, date, uuid);
create function public.list_activity_sequence_audit(
  p_start_date date default null, p_end_date date default null, p_user_id uuid default null
)
returns table (
  item_id uuid, user_id uuid, account_name text, nickname text,
  item_type text, item_label text, recorded_at timestamptz,
  device_id text, device_sequence_no bigint, deleted_at timestamptz,
  server_received_at timestamptz
)
language plpgsql stable security definer set search_path = public
as $audit_v2$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Only approved platform administrators may view activity sequence audit' using errcode = '42501';
  end if;
  return query
  select audit.item_id, audit.user_id, up.account_name, up.nickname,
         audit.item_type,
         case when audit.deleted_at is not null and audit.item_type = 'observation'
              then audit.item_label || '（已刪除）' else audit.item_label end,
         audit.recorded_at, audit.device_id, audit.device_sequence_no,
         audit.deleted_at, audit.server_received_at
  from public.activity_sequence_audit_events audit
  join public.user_profiles up on up.user_id = audit.user_id
  where (p_user_id is null or audit.user_id = p_user_id)
    and (p_start_date is null or (audit.recorded_at at time zone 'Asia/Taipei')::date >= p_start_date)
    and (p_end_date is null or (audit.recorded_at at time zone 'Asia/Taipei')::date <= p_end_date)
  order by audit.device_id, audit.device_sequence_no;
end;
$audit_v2$;
revoke all on function public.list_activity_sequence_audit(date, date, uuid) from public, anon;
grant execute on function public.list_activity_sequence_audit(date, date, uuid) to authenticated;
