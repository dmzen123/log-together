-- Shared species master list. Approved accounts may read; only system administrators may change it.
create table if not exists public.species_catalog (
  id uuid primary key default gen_random_uuid(),
  common_name text not null unique,
  scientific_name text not null default '',
  kingdom text not null default '',
  phylum text not null default '',
  class_name text not null default '',
  order_name text not null default '',
  family text not null default '',
  genus text not null default '',
  species_name text not null default '',
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null default auth.uid()
);

create index if not exists species_catalog_taxonomy_idx
  on public.species_catalog (class_name, order_name, family, common_name);

-- Keep case/whitespace variants from becoming duplicate species names.
create unique index if not exists species_catalog_common_name_normalized_uidx
  on public.species_catalog (lower(btrim(common_name)));

alter table public.species_catalog enable row level security;
grant select, insert, update, delete on public.species_catalog to authenticated;

create or replace function public.is_species_catalog_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_profiles up
    where up.user_id = auth.uid()
      and up.approval_status = 'approved'
      and up.role = 'system_admin'
  );
$$;

revoke all on function public.is_species_catalog_admin() from public;
grant execute on function public.is_species_catalog_admin() to authenticated;

drop policy if exists species_catalog_approved_read on public.species_catalog;
create policy species_catalog_approved_read
  on public.species_catalog for select to authenticated
  using (exists (
    select 1 from public.user_profiles up
    where up.user_id = auth.uid() and up.approval_status = 'approved'
  ));

drop policy if exists species_catalog_admin_insert on public.species_catalog;
create policy species_catalog_admin_insert
  on public.species_catalog for insert to authenticated
  with check (public.is_species_catalog_admin() and updated_by = auth.uid());

drop policy if exists species_catalog_admin_update on public.species_catalog;
create policy species_catalog_admin_update
  on public.species_catalog for update to authenticated
  using (public.is_species_catalog_admin())
  with check (public.is_species_catalog_admin() and updated_by = auth.uid());

drop policy if exists species_catalog_admin_delete on public.species_catalog;
create policy species_catalog_admin_delete
  on public.species_catalog for delete to authenticated
  using (public.is_species_catalog_admin());
