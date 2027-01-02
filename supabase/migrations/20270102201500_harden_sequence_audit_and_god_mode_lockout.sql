-- Use database triggers as the source of truth for activity sequence audit rows.
-- The old client RPC accepted caller-supplied metadata before the observation
-- had been persisted, allowing authenticated clients to fabricate audit events.
revoke all on function public.record_activity_sequence_audit(uuid, text, text, timestamptz, text, bigint, timestamptz)
  from public, anon, authenticated;

-- Atomically count failed God Mode credential attempts. The function is only
-- callable by the Edge Function's service role; browser clients cannot invoke it.
create or replace function public.record_god_mode_failure(p_client_key text)
returns table (failed_count integer, locked_until timestamptz)
language plpgsql
security definer
set search_path = public
as $record_failure$
begin
  if p_client_key is null or length(p_client_key) <> 64 then
    raise exception 'Invalid client key' using errcode = '22023';
  end if;

  return query
  insert into public.god_mode_attempts as existing (
    client_key, failed_count, window_started_at, locked_until, updated_at
  )
  values (p_client_key, 1, now(), null, now())
  on conflict (client_key) do update
    set failed_count = case
          when existing.locked_until is not null and existing.locked_until > now()
            then existing.failed_count
          when existing.window_started_at < now() - interval '15 minutes'
            then 1
          else existing.failed_count + 1
        end,
        window_started_at = case
          when existing.locked_until is not null and existing.locked_until > now()
            then existing.window_started_at
          when existing.window_started_at < now() - interval '15 minutes'
            then now()
          else existing.window_started_at
        end,
        locked_until = case
          when existing.locked_until is not null and existing.locked_until > now()
            then existing.locked_until
          when existing.window_started_at < now() - interval '15 minutes'
            then null
          when existing.failed_count + 1 >= 5
            then now() + interval '15 minutes'
          else null
        end,
        updated_at = now()
  returning existing.failed_count, existing.locked_until;
end;
$record_failure$;

revoke all on function public.record_god_mode_failure(text) from public, anon, authenticated;
grant execute on function public.record_god_mode_failure(text) to service_role;
