alter table public.god_mode_state
  add column if not exists owner_user_id uuid references auth.users(id) on delete restrict;

comment on column public.god_mode_state.owner_user_id is
  'Initial authorized owner of the God Mode recovery credential; used for audit attribution and self-delete protection.';

alter table public.god_mode_state enable row level security;
alter table public.god_mode_attempts enable row level security;
alter table public.god_mode_sessions enable row level security;
alter table public.god_mode_audit enable row level security;

revoke all on table public.god_mode_state from anon, authenticated;
revoke all on table public.god_mode_attempts from anon, authenticated;
revoke all on table public.god_mode_sessions from anon, authenticated;
revoke all on table public.god_mode_audit from anon, authenticated;
revoke all on sequence public.god_mode_audit_id_seq from anon, authenticated;
