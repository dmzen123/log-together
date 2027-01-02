-- Authenticated and anonymous API roles must never receive table-level
-- privileges that bypass row-level security or allow schema manipulation.
do $privileges$
declare
  bad record;
begin
  select n.nspname, c.relname, r.rolname, privilege
  into bad
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join (values ('anon'::name), ('authenticated'::name)) r(rolname)
  cross join (values ('TRUNCATE'::text), ('REFERENCES'::text), ('TRIGGER'::text)) p(privilege)
  where n.nspname = 'public'
    and c.relkind in ('r','p')
    and has_table_privilege(r.rolname, c.oid, p.privilege)
  limit 1;

  if found then
    raise exception 'Unsafe table privilege % granted to % on %.%', bad.privilege, bad.rolname, bad.nspname, bad.relname;
  end if;
end
$privileges$;
