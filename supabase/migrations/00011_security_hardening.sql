-- Security hardening migration (idempotent):
-- 1. Adds missing document_settings columns used by the Admin UI (company_tagline, director_name).
-- 2. Introduces strict active-staff / manager / chat-room helpers so users NOT in app_users
--    (or inactive accounts) can NEVER gain staff permissions via `current_client_brand() is null`.
-- 3. Tightens RLS on portal_records (protects shared_ext_snapshot payroll/employees/PPh21),
--    workspace_chats (room + sender isolation), user_signatures (owner + SUPER_ADMIN only),
--    and all staff tables + storage uploads.

alter table public.document_settings add column if not exists company_tagline text not null default '';
alter table public.document_settings add column if not exists director_name text not null default '';

create or replace function public.is_active_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      and role <> 'Client'
      and active = true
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
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      and role in ('SUPER_ADMIN', 'MANAJER_OPERASIONAL')
      and active = true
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
    public.is_active_staff()
    or (
      public.current_client_brand() is not null
      and (
        lower(coalesce(p_room_id, '')) in ('', 'global', '#global-tim')
        or lower(regexp_replace(coalesce(p_room_id, ''), '^#?klien-', '', 'i')) =
           lower(regexp_replace(coalesce(public.current_client_id(), public.current_client_brand(), ''), '[^a-zA-Z0-9]+', '', 'g'))
        or lower(regexp_replace(coalesce(p_room_id, ''), '[^a-zA-Z0-9]+', '', 'g')) =
           'klien' || lower(regexp_replace(coalesce(public.current_client_id(), public.current_client_brand(), ''), '[^a-zA-Z0-9]+', '', 'g'))
      )
    );
$$;

-- app_users
drop policy if exists "app_users_read_self_or_admin" on public.app_users;
create policy "app_users_read_self_or_admin" on public.app_users
  for select using (
    public.is_super_admin()
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    or public.is_active_staff()
  );

-- clients
drop policy if exists "clients_staff_read_basic" on public.clients;
create policy "clients_staff_read_basic" on public.clients
  for select using (
    public.is_super_admin()
    or public.is_active_staff()
    or (public.current_client_brand() is not null and lower(name) = lower(public.current_client_brand()))
  );

-- content_calendar
drop policy if exists "calendar_universal_read" on public.content_calendar;
create policy "calendar_universal_read" on public.content_calendar
  for select using (
    public.is_super_admin()
    or public.is_active_staff()
    or (
      public.current_client_brand() is not null
      and (
        lower(brand) = lower(public.current_client_brand())
        or (public.current_client_id() is not null and lower(regexp_replace(brand, '[^a-zA-Z0-9]+', '', 'g')) = lower(public.current_client_id()))
      )
    )
  );

drop policy if exists "calendar_pic_or_admin_write" on public.content_calendar;
create policy "calendar_pic_or_admin_write" on public.content_calendar
  for all using (
    public.is_super_admin()
    or public.is_active_staff()
  )
  with check (
    public.is_super_admin()
    or public.is_active_staff()
  );

-- portal_records (protect shared_ext_snapshot / payroll / employees / pph21!)
drop policy if exists "portal_records_read_write" on public.portal_records;
drop policy if exists "portal_records_finance_only" on public.portal_records;
drop policy if exists "portal_records_staff_or_owner" on public.portal_records;

create policy "portal_records_finance_only" on public.portal_records
  for all using (
    (scope = 'ext_shared' or id = 'shared_ext_snapshot')
    and public.is_super_admin_or_secretary()
  )
  with check (
    (scope = 'ext_shared' or id = 'shared_ext_snapshot')
    and public.is_super_admin_or_secretary()
  );

create policy "portal_records_staff_or_owner" on public.portal_records
  for all using (
    scope <> 'ext_shared'
    and id <> 'shared_ext_snapshot'
    and (
      public.is_super_admin()
      or (pic_email is null and public.is_active_staff())
      or (pic_email is not null and lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', '')) and (public.is_active_staff() or public.current_client_brand() is not null))
    )
  )
  with check (
    scope <> 'ext_shared'
    and id <> 'shared_ext_snapshot'
    and (
      public.is_super_admin()
      or (pic_email is null and public.is_active_staff())
      or (pic_email is not null and lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', '')) and (public.is_active_staff() or public.current_client_brand() is not null))
    )
  );

-- client_incidents
drop policy if exists "client_incidents_read" on public.client_incidents;
create policy "client_incidents_read" on public.client_incidents
  for select using (
    public.is_super_admin()
    or public.is_active_staff()
    or (
      public.current_client_brand() is not null
      and (
        lower(brand) = lower(public.current_client_brand())
        or (public.current_client_id() is not null and lower(client_id) = lower(public.current_client_id()))
      )
    )
  );

drop policy if exists "client_incidents_write" on public.client_incidents;
create policy "client_incidents_write" on public.client_incidents
  for all using (
    public.is_super_admin()
    or public.is_active_staff()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
  )
  with check (
    public.is_super_admin()
    or public.is_active_staff()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
  );

-- kol_details
drop policy if exists "kol_details_read" on public.kol_details;
create policy "kol_details_read" on public.kol_details
  for select using (
    public.is_super_admin_or_secretary()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
    or (public.is_active_staff() and (pic_email = '' or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', ''))))
  );

drop policy if exists "kol_details_write" on public.kol_details;
create policy "kol_details_write" on public.kol_details
  for all using (public.is_super_admin() or public.is_active_staff())
  with check (public.is_super_admin() or public.is_active_staff());

-- workspace_chats (per-command room + sender isolation)
drop policy if exists "workspace_chats_auth_all" on public.workspace_chats;
drop policy if exists "workspace_chats_select" on public.workspace_chats;
drop policy if exists "workspace_chats_insert" on public.workspace_chats;
drop policy if exists "workspace_chats_update" on public.workspace_chats;
drop policy if exists "workspace_chats_delete" on public.workspace_chats;

create policy "workspace_chats_select" on public.workspace_chats
  for select using (public.can_access_chat_room(room_id));

create policy "workspace_chats_insert" on public.workspace_chats
  for insert with check (
    public.can_access_chat_room(room_id)
    and lower(sender_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

create policy "workspace_chats_update" on public.workspace_chats
  for update using (
    public.is_manager_or_admin()
    or lower(sender_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
  with check (
    public.is_manager_or_admin()
    or lower(sender_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

create policy "workspace_chats_delete" on public.workspace_chats
  for delete using (
    public.is_manager_or_admin()
    or lower(sender_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- document_validations
drop policy if exists "document_validations_auth_read" on public.document_validations;
create policy "document_validations_auth_read" on public.document_validations
  for select using (public.is_super_admin_or_secretary() or public.is_active_staff());

drop policy if exists "document_validations_staff_write" on public.document_validations;
create policy "document_validations_staff_write" on public.document_validations
  for all using (public.is_super_admin_or_secretary() or public.is_active_staff())
  with check (public.is_super_admin_or_secretary() or public.is_active_staff());

-- client_recommendations
drop policy if exists "client_recommendations_read" on public.client_recommendations;
create policy "client_recommendations_read" on public.client_recommendations
  for select using (
    public.is_super_admin_or_secretary()
    or public.is_active_staff()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
  );

drop policy if exists "client_recommendations_write" on public.client_recommendations;
create policy "client_recommendations_write" on public.client_recommendations
  for all using (public.is_super_admin() or public.is_active_staff())
  with check (public.is_super_admin() or public.is_active_staff());

-- client_monitoring
drop policy if exists "client_monitoring_read" on public.client_monitoring;
create policy "client_monitoring_read" on public.client_monitoring
  for select using (
    public.is_super_admin_or_secretary()
    or public.is_active_staff()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
  );

drop policy if exists "client_monitoring_write" on public.client_monitoring;
create policy "client_monitoring_write" on public.client_monitoring
  for all using (public.is_super_admin() or public.is_active_staff())
  with check (public.is_super_admin() or public.is_active_staff());

-- visit_schedules
drop policy if exists "visit_schedules_read" on public.visit_schedules;
create policy "visit_schedules_read" on public.visit_schedules
  for select using (
    public.is_super_admin()
    or public.is_active_staff()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
  );

drop policy if exists "visit_schedules_write" on public.visit_schedules;
create policy "visit_schedules_write" on public.visit_schedules
  for all using (public.is_super_admin() or public.is_active_staff())
  with check (public.is_super_admin() or public.is_active_staff());

-- user_signatures (owner + SUPER_ADMIN only; no cross-account signature leaks)
drop policy if exists "user_signatures_read" on public.user_signatures;
create policy "user_signatures_read" on public.user_signatures
  for select using (
    public.is_super_admin()
    or lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- storage.objects upload requires active staff whitelist membership
drop policy if exists "content_media_staff_upload" on storage.objects;
create policy "content_media_staff_upload" on storage.objects
  for insert with check (
    bucket_id = 'content-media'
    and public.is_active_staff()
  );
