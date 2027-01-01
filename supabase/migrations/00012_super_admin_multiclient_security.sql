-- Super Admin security hardening, Auth UUID link, Multiple Client Selection (many-to-many),
-- last-SUPER_ADMIN protection, privilege-escalation guard, and strict active-user RLS policies.
-- Fully idempotent & non-destructive (preserves all existing rows).

-- 1. Extend app_users for Auth linkage, multi-client cache columns, and optimistic versioning
alter table public.app_users add column if not exists auth_user_id uuid;
alter table public.app_users add column if not exists client_ids jsonb not null default '[]'::jsonb;
alter table public.app_users add column if not exists brands jsonb not null default '[]'::jsonb;
alter table public.app_users add column if not exists version integer not null default 1;

create unique index if not exists idx_app_users_auth_user_id
  on public.app_users (auth_user_id)
  where auth_user_id is not null;

create index if not exists idx_app_users_role_active
  on public.app_users (role, active);

create index if not exists idx_clients_lower_name
  on public.clients (lower(name));

drop trigger if exists trg_app_users_version on public.app_users;
create trigger trg_app_users_version
  before update on public.app_users
  for each row execute function public.bump_row_version();

-- 2. Many-to-many User <-> Client relationship table (Multiple Client Selection)
create table if not exists public.user_clients (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  client_id text not null references public.clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create index if not exists idx_user_clients_user_id on public.user_clients (user_id);
create index if not exists idx_user_clients_client_id on public.user_clients (client_id);

alter table public.user_clients enable row level security;
alter table public.user_clients replica identity full;

grant select, insert, update, delete on public.user_clients to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'user_clients'
    ) then
      execute 'alter publication supabase_realtime add table public.user_clients';
    end if;
  end if;
end $$;

-- 3. Safe non-destructive backfill of user_clients & app_users.client_ids / brands from legacy single client_id / brand
insert into public.user_clients (user_id, client_id)
select u.id, c.id
from public.app_users u
join public.clients c
  on (coalesce(u.client_id, '') <> '' and lower(c.id) = lower(u.client_id))
  or (coalesce(u.brand, '') <> '' and lower(c.name) = lower(u.brand))
on conflict (user_id, client_id) do nothing;

update public.app_users u
set
  client_ids = coalesce(sub.cids, u.client_ids),
  brands = coalesce(sub.bnames, u.brands)
from (
  select
    uc.user_id,
    jsonb_agg(distinct uc.client_id order by uc.client_id) as cids,
    jsonb_agg(distinct c.name order by c.name) as bnames
  from public.user_clients uc
  join public.clients c on c.id = uc.client_id
  group by uc.user_id
) sub
where u.id = sub.user_id
  and (
    jsonb_typeof(u.client_ids) <> 'array'
    or jsonb_array_length(u.client_ids) = 0
  );

-- Also populate client_ids/brands for legacy rows whose brand is not yet in public.clients
update public.app_users
set
  client_ids = case
    when jsonb_typeof(client_ids) = 'array' and jsonb_array_length(client_ids) > 0 then client_ids
    when coalesce(client_id, '') <> '' then jsonb_build_array(client_id)
    else '[]'::jsonb
  end,
  brands = case
    when jsonb_typeof(brands) = 'array' and jsonb_array_length(brands) > 0 then brands
    when coalesce(brand, '') <> '' then jsonb_build_array(brand)
    else '[]'::jsonb
  end
where (coalesce(client_id, '') <> '' or coalesce(brand, '') <> '')
  and (
    jsonb_typeof(client_ids) <> 'array'
    or jsonb_array_length(client_ids) = 0
    or jsonb_typeof(brands) <> 'array'
    or jsonb_array_length(brands) = 0
  );

-- 4. Database-level protection: never delete or demote/deactivate the last active SUPER_ADMIN
create or replace function public.protect_last_super_admin()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  remaining_count integer;
begin
  if old.role = 'SUPER_ADMIN' and old.active = true then
    if tg_op = 'DELETE'
      or (tg_op = 'UPDATE' and (new.role <> 'SUPER_ADMIN' or new.active = false))
    then
      select count(*) into remaining_count
      from public.app_users
      where role = 'SUPER_ADMIN'
        and active = true
        and id <> old.id;

      if remaining_count < 1 then
        raise exception 'Tidak dapat menghapus atau menonaktifkan Super Admin terakhir.'
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_app_users_protect_last_super_admin on public.app_users;
create trigger trg_app_users_protect_last_super_admin
  before update or delete on public.app_users
  for each row execute function public.protect_last_super_admin();

-- 5. Database-level privilege escalation guard for direct PostgREST self-profile updates
-- Must be SECURITY INVOKER so current_user reflects the calling role (authenticated vs service_role/postgres)
create or replace function public.guard_app_user_self_update()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  jwt_role text := lower(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', ''));
begin
  -- Service role / postgres superuser (when not acting as an authenticated JWT user) or active SUPER_ADMIN may update privileged columns
  if (current_user in ('postgres', 'service_role', 'supabase_admin') and jwt_role <> 'authenticated')
    or public.is_super_admin()
  then
    return new;
  end if;

  if new.role is distinct from old.role
    or new.portal_role_id is distinct from old.portal_role_id
    or new.active is distinct from old.active
    or new.email is distinct from old.email
    or new.auth_user_id is distinct from old.auth_user_id
    or new.client_id is distinct from old.client_id
    or new.brand is distinct from old.brand
    or new.client_ids is distinct from old.client_ids
    or new.brands is distinct from old.brands
    or new.allowed_submenus is distinct from old.allowed_submenus
    or new.employee_id is distinct from old.employee_id
  then
    raise exception 'Hanya Super Admin yang dapat mengubah role, email, status aktif, atau relasi klien.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_app_users_guard_self_update on public.app_users;
create trigger trg_app_users_guard_self_update
  before update on public.app_users
  for each row execute function public.guard_app_user_self_update();

-- 6. Strengthened RBAC & Multi-Client helper functions (eliminates unregistered authenticated bypass)
create or replace function public.current_app_user_email()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''));
$$;

create or replace function public.is_active_app_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where active = true
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
  );
$$;

create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where active = true
      and role = 'SUPER_ADMIN'
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
  );
$$;

create or replace function public.is_super_admin_or_secretary()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where active = true
      and role in ('SUPER_ADMIN', 'SEKRETARIS')
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
  );
$$;

create or replace function public.is_active_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where active = true
      and role <> 'Client'
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
  );
$$;

create or replace function public.is_manager_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where active = true
      and role in ('SUPER_ADMIN', 'MANAJER_OPERASIONAL')
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
  );
$$;

create or replace function public.is_client_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where active = true
      and role = 'Client'
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
  );
$$;

create or replace function public.user_assigned_client_ids()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select id, client_id, client_ids
    from public.app_users
    where active = true
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
    limit 1
  ),
  raw_ids as (
    select lower(uc.client_id) as cid
    from public.user_clients uc
    join me on me.id = uc.user_id
    union
    select lower(nullif(me.client_id, '')) as cid from me
    union
    select lower(elem) as cid
    from me, jsonb_array_elements_text(
      case when jsonb_typeof(me.client_ids) = 'array' then me.client_ids else '[]'::jsonb end
    ) as elem
  )
  select coalesce(array_agg(distinct cid) filter (where cid is not null and cid <> ''), array[]::text[])
  from raw_ids;
$$;

create or replace function public.user_assigned_brands()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select id, brand, brands
    from public.app_users
    where active = true
      and (
        (auth.uid() is not null and auth_user_id = auth.uid())
        or (public.current_app_user_email() <> '' and lower(email) = public.current_app_user_email())
      )
    limit 1
  ),
  raw_brands as (
    select lower(c.name) as bname
    from public.user_clients uc
    join me on me.id = uc.user_id
    join public.clients c on c.id = uc.client_id
    union
    select lower(nullif(me.brand, '')) as bname from me
    union
    select lower(elem) as bname
    from me, jsonb_array_elements_text(
      case when jsonb_typeof(me.brands) = 'array' then me.brands else '[]'::jsonb end
    ) as elem
  )
  select coalesce(array_agg(distinct bname) filter (where bname is not null and bname <> ''), array[]::text[])
  from raw_brands;
$$;

create or replace function public.can_access_brand(target_brand text, target_client_id text default '')
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    public.is_super_admin()
    or (
      public.is_active_staff()
      and (
        cardinality(public.user_assigned_client_ids()) = 0
        or (coalesce(target_client_id, '') <> '' and lower(target_client_id) = any(public.user_assigned_client_ids()))
        or (coalesce(target_brand, '') <> '' and lower(target_brand) = any(public.user_assigned_brands()))
        or (coalesce(target_brand, '') <> '' and lower(regexp_replace(target_brand, '[^a-zA-Z0-9]+', '', 'g')) = any(public.user_assigned_client_ids()))
      )
    )
    or (
      public.is_client_user()
      and (
        (coalesce(target_client_id, '') <> '' and lower(target_client_id) = any(public.user_assigned_client_ids()))
        or (coalesce(target_brand, '') <> '' and lower(target_brand) = any(public.user_assigned_brands()))
        or (coalesce(target_brand, '') <> '' and lower(regexp_replace(target_brand, '[^a-zA-Z0-9]+', '', 'g')) = any(public.user_assigned_client_ids()))
      )
    );
$$;

create or replace function public.can_access_chat_room(p_room_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    public.is_super_admin()
    or public.is_active_staff()
    or (
      public.is_client_user()
      and (
        lower(coalesce(p_room_id, '')) in ('', 'global', '#global-tim')
        or exists (
          select 1
          from unnest(public.user_assigned_client_ids() || public.user_assigned_brands()) as assigned
          where coalesce(assigned, '') <> ''
            and (
              lower(regexp_replace(coalesce(p_room_id, ''), '^#?klien-', '', 'i')) =
                lower(regexp_replace(assigned, '[^a-zA-Z0-9]+', '', 'g'))
              or lower(regexp_replace(coalesce(p_room_id, ''), '[^a-zA-Z0-9]+', '', 'g')) =
                'klien' || lower(regexp_replace(assigned, '[^a-zA-Z0-9]+', '', 'g'))
            )
        )
      )
    );
$$;

-- Keep legacy singular helpers consistent with multi-client storage
create or replace function public.current_client_brand()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    nullif(u.brand, ''),
    (select c.name from public.user_clients uc join public.clients c on c.id = uc.client_id where uc.user_id = u.id order by uc.created_at asc limit 1)
  )
  from public.app_users u
  where u.active = true
    and u.role = 'Client'
    and (
      (auth.uid() is not null and u.auth_user_id = auth.uid())
      or (public.current_app_user_email() <> '' and lower(u.email) = public.current_app_user_email())
    )
  limit 1;
$$;

create or replace function public.current_client_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    nullif(u.client_id, ''),
    (select uc.client_id from public.user_clients uc where uc.user_id = u.id order by uc.created_at asc limit 1)
  )
  from public.app_users u
  where u.active = true
    and u.role = 'Client'
    and (
      (auth.uid() is not null and u.auth_user_id = auth.uid())
      or (public.current_app_user_email() <> '' and lower(u.email) = public.current_app_user_email())
    )
  limit 1;
$$;

-- 7. Replace RLS policies with strict TO authenticated + active whitelist + multi-client checks

-- app_users
drop policy if exists "app_users_read_self_or_admin" on public.app_users;
create policy "app_users_read_self_or_admin" on public.app_users
  for select to authenticated
  using (
    public.is_super_admin()
    or lower(email) = public.current_app_user_email()
    or (auth.uid() is not null and auth_user_id = auth.uid())
    or public.is_active_staff()
  );

drop policy if exists "app_users_self_profile_update" on public.app_users;
create policy "app_users_self_profile_update" on public.app_users
  for update to authenticated
  using (
    active = true
    and (
      lower(email) = public.current_app_user_email()
      or (auth.uid() is not null and auth_user_id = auth.uid())
    )
  )
  with check (
    active = true
    and (
      lower(email) = public.current_app_user_email()
      or (auth.uid() is not null and auth_user_id = auth.uid())
    )
  );

drop policy if exists "app_users_admin_write" on public.app_users;
create policy "app_users_admin_write" on public.app_users
  for all to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

-- user_clients (SUPER_ADMIN writes; self or staff reads)
drop policy if exists "user_clients_read" on public.user_clients;
create policy "user_clients_read" on public.user_clients
  for select to authenticated
  using (
    public.is_super_admin()
    or public.is_active_staff()
    or exists (
      select 1 from public.app_users u
      where u.id = user_clients.user_id
        and u.active = true
        and (
          lower(u.email) = public.current_app_user_email()
          or (auth.uid() is not null and u.auth_user_id = auth.uid())
        )
    )
  );

drop policy if exists "user_clients_super_admin_write" on public.user_clients;
create policy "user_clients_super_admin_write" on public.user_clients
  for all to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

-- clients (SUPER_ADMIN writes; active staff or assigned Client reads)
drop policy if exists "clients_admin_all" on public.clients;
create policy "clients_admin_all" on public.clients
  for all to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "clients_staff_read_basic" on public.clients;
create policy "clients_staff_read_basic" on public.clients
  for select to authenticated
  using (public.can_access_brand(name, id));

-- system_configs
drop policy if exists "system_configs_read_all" on public.system_configs;
create policy "system_configs_read_all" on public.system_configs
  for select to authenticated
  using (public.is_active_app_user());

drop policy if exists "system_configs_admin_write" on public.system_configs;
create policy "system_configs_admin_write" on public.system_configs
  for all to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

-- content_calendar (multi-client aware + active user required)
drop policy if exists "calendar_universal_read" on public.content_calendar;
create policy "calendar_universal_read" on public.content_calendar
  for select to authenticated
  using (public.can_access_brand(brand, ''));

drop policy if exists "calendar_pic_or_admin_write" on public.content_calendar;
create policy "calendar_pic_or_admin_write" on public.content_calendar
  for all to authenticated
  using (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, '')))
  with check (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, '')));

drop policy if exists "calendar_client_feedback_update" on public.content_calendar;
create policy "calendar_client_feedback_update" on public.content_calendar
  for update to authenticated
  using (public.is_client_user() and public.can_access_brand(brand, ''))
  with check (public.is_client_user() and public.can_access_brand(brand, ''));

-- media_assets
drop policy if exists "media_assets_isolation" on public.media_assets;
create policy "media_assets_isolation" on public.media_assets
  for select to authenticated
  using (
    public.is_super_admin()
    or (public.is_active_app_user() and lower(pic_email) = public.current_app_user_email())
    or (public.is_client_user() and public.can_access_brand(brand, ''))
  );

drop policy if exists "media_assets_pic_or_admin_write" on public.media_assets;
create policy "media_assets_pic_or_admin_write" on public.media_assets
  for all to authenticated
  using (
    public.is_super_admin()
    or (public.is_active_staff() and lower(pic_email) = public.current_app_user_email())
  )
  with check (
    public.is_super_admin()
    or (public.is_active_staff() and lower(pic_email) = public.current_app_user_email())
  );

-- portal_records (preserve strict finance isolation for shared_ext_snapshot / workspace_ext)
drop policy if exists "portal_records_read_write" on public.portal_records;
drop policy if exists "portal_records_finance_only" on public.portal_records;
drop policy if exists "portal_records_staff_or_owner" on public.portal_records;

create policy "portal_records_finance_only" on public.portal_records
  for all to authenticated
  using (
    (scope in ('ext_shared', 'ext') or id in ('shared_ext_snapshot', 'workspace_ext'))
    and public.is_super_admin_or_secretary()
  )
  with check (
    (scope in ('ext_shared', 'ext') or id in ('shared_ext_snapshot', 'workspace_ext'))
    and public.is_super_admin_or_secretary()
  );

create policy "portal_records_staff_or_owner" on public.portal_records
  for all to authenticated
  using (
    scope not in ('ext_shared', 'ext')
    and id not in ('shared_ext_snapshot', 'workspace_ext')
    and (
      public.is_super_admin()
      or (
        public.is_active_staff()
        and (pic_email is null or lower(pic_email) = public.current_app_user_email())
      )
      or (
        public.is_client_user()
        and (
          (brand is not null and public.can_access_brand(brand, ''))
          or (pic_email is not null and lower(pic_email) = public.current_app_user_email())
        )
      )
    )
  )
  with check (
    scope not in ('ext_shared', 'ext')
    and id not in ('shared_ext_snapshot', 'workspace_ext')
    and (
      public.is_super_admin()
      or (
        public.is_active_staff()
        and (pic_email is null or lower(pic_email) = public.current_app_user_email())
      )
    )
  );

-- client_incidents
drop policy if exists "client_incidents_read" on public.client_incidents;
create policy "client_incidents_read" on public.client_incidents
  for select to authenticated
  using (public.can_access_brand(brand, client_id));

drop policy if exists "client_incidents_write" on public.client_incidents;
create policy "client_incidents_write" on public.client_incidents
  for all to authenticated
  using (
    public.is_super_admin()
    or (public.is_active_staff() and public.can_access_brand(brand, client_id))
    or (public.is_client_user() and public.can_access_brand(brand, client_id))
  )
  with check (
    public.is_super_admin()
    or (public.is_active_staff() and public.can_access_brand(brand, client_id))
    or (public.is_client_user() and public.can_access_brand(brand, client_id))
  );

-- kol_details
drop policy if exists "kol_details_read" on public.kol_details;
create policy "kol_details_read" on public.kol_details
  for select to authenticated
  using (
    public.is_super_admin_or_secretary()
    or (public.is_client_user() and public.can_access_brand(brand, ''))
    or (public.is_active_staff() and (pic_email = '' or lower(pic_email) = public.current_app_user_email()) and public.can_access_brand(brand, ''))
  );

drop policy if exists "kol_details_write" on public.kol_details;
create policy "kol_details_write" on public.kol_details
  for all to authenticated
  using (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, '')))
  with check (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, '')));

-- workspace_chats (room + multi-client + sender isolation)
drop policy if exists "workspace_chats_auth_all" on public.workspace_chats;
drop policy if exists "workspace_chats_select" on public.workspace_chats;
drop policy if exists "workspace_chats_insert" on public.workspace_chats;
drop policy if exists "workspace_chats_update" on public.workspace_chats;
drop policy if exists "workspace_chats_delete" on public.workspace_chats;
drop policy if exists "workspace_chats_active_read" on public.workspace_chats;
drop policy if exists "workspace_chats_active_insert" on public.workspace_chats;
drop policy if exists "workspace_chats_owner_or_admin_update" on public.workspace_chats;
drop policy if exists "workspace_chats_owner_or_admin_delete" on public.workspace_chats;

create policy "workspace_chats_select" on public.workspace_chats
  for select to authenticated
  using (public.can_access_chat_room(room_id));

create policy "workspace_chats_insert" on public.workspace_chats
  for insert to authenticated
  with check (
    public.can_access_chat_room(room_id)
    and lower(sender_email) = public.current_app_user_email()
  );

create policy "workspace_chats_update" on public.workspace_chats
  for update to authenticated
  using (
    public.is_manager_or_admin()
    or (public.is_active_app_user() and lower(sender_email) = public.current_app_user_email())
  )
  with check (
    public.is_manager_or_admin()
    or (public.is_active_app_user() and lower(sender_email) = public.current_app_user_email())
  );

create policy "workspace_chats_delete" on public.workspace_chats
  for delete to authenticated
  using (
    public.is_manager_or_admin()
    or (public.is_active_app_user() and lower(sender_email) = public.current_app_user_email())
  );

-- document_validations
drop policy if exists "document_validations_auth_read" on public.document_validations;
create policy "document_validations_auth_read" on public.document_validations
  for select to authenticated
  using (public.is_super_admin_or_secretary() or public.is_active_staff());

drop policy if exists "document_validations_staff_write" on public.document_validations;
create policy "document_validations_staff_write" on public.document_validations
  for all to authenticated
  using (public.is_super_admin_or_secretary() or public.is_active_staff())
  with check (public.is_super_admin_or_secretary() or public.is_active_staff());

-- client_recommendations
drop policy if exists "client_recommendations_read" on public.client_recommendations;
create policy "client_recommendations_read" on public.client_recommendations
  for select to authenticated
  using (public.is_super_admin_or_secretary() or public.can_access_brand(brand, client_id));

drop policy if exists "client_recommendations_write" on public.client_recommendations;
create policy "client_recommendations_write" on public.client_recommendations
  for all to authenticated
  using (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, client_id)))
  with check (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, client_id)));

-- client_monitoring
drop policy if exists "client_monitoring_read" on public.client_monitoring;
create policy "client_monitoring_read" on public.client_monitoring
  for select to authenticated
  using (public.is_super_admin_or_secretary() or public.can_access_brand(brand, client_id));

drop policy if exists "client_monitoring_write" on public.client_monitoring;
create policy "client_monitoring_write" on public.client_monitoring
  for all to authenticated
  using (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, client_id)))
  with check (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, client_id)));

-- visit_schedules
drop policy if exists "visit_schedules_read" on public.visit_schedules;
create policy "visit_schedules_read" on public.visit_schedules
  for select to authenticated
  using (public.can_access_brand(brand, client_id));

drop policy if exists "visit_schedules_write" on public.visit_schedules;
create policy "visit_schedules_write" on public.visit_schedules
  for all to authenticated
  using (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, client_id)))
  with check (public.is_super_admin() or (public.is_active_staff() and public.can_access_brand(brand, client_id)));

-- user_signatures (strict owner or SUPER_ADMIN)
drop policy if exists "user_signatures_read" on public.user_signatures;
create policy "user_signatures_read" on public.user_signatures
  for select to authenticated
  using (
    public.is_super_admin()
    or (public.is_active_app_user() and lower(owner_email) = public.current_app_user_email())
  );

drop policy if exists "user_signatures_write" on public.user_signatures;
create policy "user_signatures_write" on public.user_signatures
  for all to authenticated
  using (
    public.is_super_admin()
    or (public.is_active_app_user() and lower(owner_email) = public.current_app_user_email())
  )
  with check (
    public.is_super_admin()
    or (public.is_active_app_user() and lower(owner_email) = public.current_app_user_email())
  );

-- storage.objects: restrict staff uploads to active staff only
drop policy if exists "content_media_staff_upload" on storage.objects;
create policy "content_media_staff_upload" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'content-media'
    and public.is_active_staff()
  );
