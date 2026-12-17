-- Extensions and generic helper functions.

create extension if not exists "pgcrypto";

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Optimistic-concurrency counter: incremented on every UPDATE so clients can detect
-- that another device changed the same row (UPDATE ... WHERE id = $1 AND version = $2).
create or replace function public.bump_row_version()
returns trigger language plpgsql as $$
begin
  new.version := coalesce(old.version, 0) + 1;
  return new;
end;
$$;
