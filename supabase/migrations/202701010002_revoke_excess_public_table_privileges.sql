-- Supabase's current table ACLs grant anon/authenticated more than row-level
-- DML, including TRUNCATE. RLS does not protect TRUNCATE, so revoke these
-- bypass privileges from every existing public table.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
