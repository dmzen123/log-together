-- Persist selectable flight altitude bands for survey observations.
alter table public.observations
  add column if not exists altitude_range text;
