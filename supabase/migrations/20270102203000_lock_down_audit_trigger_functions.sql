-- Trigger functions are implementation details, never callable as PostgREST RPCs.
revoke all on function public.capture_observation_sequence_audit() from public, anon, authenticated;
revoke all on function public.capture_attendance_sequence_audit() from public, anon, authenticated;
