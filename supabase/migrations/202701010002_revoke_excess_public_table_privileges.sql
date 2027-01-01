-- Supabase's current default table ACLs grant anon/authenticated more than
-- row-level DML, including TRUNCATE. RLS does not protect TRUNCATE, so a
-- signed-in user could otherwise empty every exposed public table.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

-- Prevent the same over-grant from returning when future public tables are
-- created by either role used by this project's migrations.
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
alter default privileges for role supabase_admin in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
