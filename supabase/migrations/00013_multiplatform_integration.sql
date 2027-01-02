-- Multi-platform integration migration (idempotent & non-destructive):
-- 1. Adds structured jsonb `platforms` column to kol_details, client_incidents, and media_assets
--    (and `platform` text to media_assets) so every module stores canonical multi-platform arrays.
-- 2. Backfills existing single/comma-separated `platform` strings into `platforms` jsonb arrays
--    and repairs any malformed single-element comma strings inside content_calendar.platforms.
-- 3. Adds GIN indexes on jsonb `platforms` columns for fast multi-platform filtering.

alter table public.kol_details
  add column if not exists platforms jsonb not null default '["Instagram"]'::jsonb;

alter table public.client_incidents
  add column if not exists platforms jsonb not null default '[]'::jsonb;

alter table public.media_assets
  add column if not exists platform text not null default '';

alter table public.media_assets
  add column if not exists platforms jsonb not null default '[]'::jsonb;

-- Backfill kol_details.platforms from legacy platform text without touching rows already populated
update public.kol_details
set platforms = coalesce(
  (
    select jsonb_agg(distinct trim(tok) order by trim(tok))
    from unnest(regexp_split_to_array(coalesce(platform, ''), '[,;|+]+')) as tok
    where trim(tok) <> ''
  ),
  '["Instagram"]'::jsonb
)
where coalesce(platform, '') <> ''
  and (
    jsonb_typeof(platforms) <> 'array'
    or jsonb_array_length(platforms) = 0
    or (
      jsonb_array_length(platforms) = 1
      and platforms ->> 0 = 'Instagram'
      and lower(trim(platform)) <> 'instagram'
    )
  );

-- Backfill client_incidents.platforms from legacy platform text
update public.client_incidents
set platforms = coalesce(
  (
    select jsonb_agg(distinct trim(tok) order by trim(tok))
    from unnest(regexp_split_to_array(coalesce(platform, ''), '[,;|+]+')) as tok
    where trim(tok) <> ''
  ),
  '[]'::jsonb
)
where coalesce(platform, '') <> ''
  and (
    jsonb_typeof(platforms) <> 'array'
    or jsonb_array_length(platforms) = 0
  );

-- Repair content_calendar.platforms rows where a comma-joined string was stored as 1 array element
update public.content_calendar
set platforms = coalesce(
  (
    select jsonb_agg(distinct trim(tok) order by trim(tok))
    from unnest(regexp_split_to_array(coalesce(platform, ''), '[,;|+]+')) as tok
    where trim(tok) <> ''
  ),
  '["Instagram"]'::jsonb
)
where coalesce(platform, '') <> ''
  and (
    jsonb_typeof(platforms) <> 'array'
    or jsonb_array_length(platforms) = 0
    or exists (
      select 1
      from jsonb_array_elements_text(platforms) as elem
      where elem ~ '[,;|+]'
    )
  );

create index if not exists idx_content_calendar_platforms_gin
  on public.content_calendar using gin (platforms);

create index if not exists idx_kol_details_platforms_gin
  on public.kol_details using gin (platforms);
