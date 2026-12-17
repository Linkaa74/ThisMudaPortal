-- RLS policies and table grants (explicit per command; server_state intentionally has none).

-- Idempotent RLS Policies
drop policy if exists "app_users_read_self_or_admin" on public.app_users;

create policy "app_users_read_self_or_admin" on public.app_users
  for select using (
    public.is_super_admin()
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "app_users_admin_write" on public.app_users;

create policy "app_users_admin_write" on public.app_users
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "clients_admin_all" on public.clients;

create policy "clients_admin_all" on public.clients
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "clients_staff_read_basic" on public.clients;

create policy "clients_staff_read_basic" on public.clients
  for select using (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or public.current_client_brand() is null
      or lower(name) = lower(public.current_client_brand())
    )
  );

drop policy if exists "system_configs_public_front" on public.system_configs;

create policy "system_configs_public_front" on public.system_configs
  for select using (key = 'front_dashboard');

drop policy if exists "system_configs_read_all" on public.system_configs;

create policy "system_configs_read_all" on public.system_configs
  for select using (auth.role() = 'authenticated');

drop policy if exists "system_configs_admin_write" on public.system_configs;

create policy "system_configs_admin_write" on public.system_configs
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "calendar_universal_read" on public.content_calendar;

create policy "calendar_universal_read" on public.content_calendar
  for select using (
    public.is_super_admin()
    or (
      public.current_client_brand() is not null
      and (
        lower(brand) = lower(public.current_client_brand())
        or (public.current_client_id() is not null and lower(regexp_replace(brand, '[^a-zA-Z0-9]+', '', 'g')) = lower(public.current_client_id()))
      )
    )
    or (
      public.current_client_brand() is null
      and auth.role() = 'authenticated'
    )
  );

drop policy if exists "calendar_pic_or_admin_write" on public.content_calendar;

create policy "calendar_pic_or_admin_write" on public.content_calendar
  for all using (
    public.is_super_admin()
    or (
      public.current_client_brand() is null
      and auth.role() = 'authenticated'
    )
  )
  with check (
    public.is_super_admin()
    or (
      public.current_client_brand() is null
      and auth.role() = 'authenticated'
    )
  );

drop policy if exists "calendar_client_feedback_update" on public.content_calendar;

create policy "calendar_client_feedback_update" on public.content_calendar
  for update using (
    public.current_client_brand() is not null
    and (
      lower(brand) = lower(public.current_client_brand())
      or (public.current_client_id() is not null and lower(regexp_replace(brand, '[^a-zA-Z0-9]+', '', 'g')) = lower(public.current_client_id()))
    )
  )
  with check (
    public.current_client_brand() is not null
    and (
      lower(brand) = lower(public.current_client_brand())
      or (public.current_client_id() is not null and lower(regexp_replace(brand, '[^a-zA-Z0-9]+', '', 'g')) = lower(public.current_client_id()))
    )
  );

drop policy if exists "media_assets_isolation" on public.media_assets;

create policy "media_assets_isolation" on public.media_assets
  for select using (
    public.is_super_admin()
    or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
  );

drop policy if exists "media_assets_pic_or_admin_write" on public.media_assets;

create policy "media_assets_pic_or_admin_write" on public.media_assets
  for all using (
    public.is_super_admin()
    or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
  with check (
    public.is_super_admin()
    or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "portal_records_read_write" on public.portal_records;

create policy "portal_records_read_write" on public.portal_records
  for all using (
    public.is_super_admin()
    or (
      auth.role() = 'authenticated'
      and (pic_email is null or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
    )
  )
  with check (
    public.is_super_admin()
    or (
      auth.role() = 'authenticated'
      and (pic_email is null or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
    )
  );

drop policy if exists "subsidiaries_public_read" on public.subsidiaries;

create policy "subsidiaries_public_read" on public.subsidiaries
  for select using (true);

drop policy if exists "subsidiaries_admin_write" on public.subsidiaries;

create policy "subsidiaries_admin_write" on public.subsidiaries
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "client_incidents_read" on public.client_incidents;

create policy "client_incidents_read" on public.client_incidents
  for select using (
    public.is_super_admin()
    or (
      public.current_client_brand() is not null
      and (
        lower(brand) = lower(public.current_client_brand())
        or (public.current_client_id() is not null and lower(client_id) = lower(public.current_client_id()))
      )
    )
    or (
      public.current_client_brand() is null
      and auth.role() = 'authenticated'
    )
  );

drop policy if exists "client_incidents_write" on public.client_incidents;

create policy "client_incidents_write" on public.client_incidents
  for all using (
    public.is_super_admin()
    or (
      public.current_client_brand() is null
      and auth.role() = 'authenticated'
    )
    or (
      public.current_client_brand() is not null
      and lower(brand) = lower(public.current_client_brand())
    )
  )
  with check (
    public.is_super_admin()
    or (
      public.current_client_brand() is null
      and auth.role() = 'authenticated'
    )
    or (
      public.current_client_brand() is not null
      and lower(brand) = lower(public.current_client_brand())
    )
  );

drop policy if exists "contact_inquiries_insert_any" on public.contact_inquiries;

create policy "contact_inquiries_insert_any" on public.contact_inquiries
  for insert with check (true);

drop policy if exists "contact_inquiries_admin_read" on public.contact_inquiries;

create policy "contact_inquiries_admin_read" on public.contact_inquiries
  for select using (public.is_super_admin());

drop policy if exists "finance_records_dir_sec_all" on public.finance_records;

create policy "finance_records_dir_sec_all" on public.finance_records
  for all using (public.is_super_admin_or_secretary())
  with check (public.is_super_admin_or_secretary());

drop policy if exists "kol_details_read" on public.kol_details;

create policy "kol_details_read" on public.kol_details
  for select using (
    public.is_super_admin_or_secretary()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
    or (public.current_client_brand() is null and (pic_email = '' or lower(pic_email) = lower(coalesce(auth.jwt() ->> 'email', ''))))
  );

drop policy if exists "kol_details_write" on public.kol_details;

create policy "kol_details_write" on public.kol_details
  for all using (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  )
  with check (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "document_settings_public_read" on public.document_settings;

create policy "document_settings_public_read" on public.document_settings
  for select using (true);

drop policy if exists "document_settings_admin_write" on public.document_settings;

create policy "document_settings_admin_write" on public.document_settings
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "landing_portfolios_public_read" on public.landing_portfolios;

create policy "landing_portfolios_public_read" on public.landing_portfolios
  for select using (true);

drop policy if exists "landing_portfolios_admin_write" on public.landing_portfolios;

create policy "landing_portfolios_admin_write" on public.landing_portfolios
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "workspace_chats_auth_all" on public.workspace_chats;

create policy "workspace_chats_auth_all" on public.workspace_chats
  for all using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

drop policy if exists "document_validations_auth_read" on public.document_validations;

create policy "document_validations_auth_read" on public.document_validations
  for select using (auth.role() = 'authenticated');

drop policy if exists "document_validations_staff_write" on public.document_validations;

create policy "document_validations_staff_write" on public.document_validations
  for all using (public.is_super_admin_or_secretary() or (public.current_client_brand() is null and auth.role() = 'authenticated'))
  with check (public.is_super_admin_or_secretary() or (public.current_client_brand() is null and auth.role() = 'authenticated'));

drop policy if exists "client_recommendations_read" on public.client_recommendations;

create policy "client_recommendations_read" on public.client_recommendations
  for select using (
    public.is_super_admin_or_secretary()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "client_recommendations_write" on public.client_recommendations;

create policy "client_recommendations_write" on public.client_recommendations
  for all using (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  )
  with check (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "client_monitoring_read" on public.client_monitoring;

create policy "client_monitoring_read" on public.client_monitoring
  for select using (
    public.is_super_admin_or_secretary()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "client_monitoring_write" on public.client_monitoring;

create policy "client_monitoring_write" on public.client_monitoring
  for all using (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  )
  with check (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "visit_schedules_read" on public.visit_schedules;

create policy "visit_schedules_read" on public.visit_schedules
  for select using (
    public.is_super_admin()
    or (public.current_client_brand() is not null and lower(brand) = lower(public.current_client_brand()))
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "visit_schedules_write" on public.visit_schedules;

create policy "visit_schedules_write" on public.visit_schedules
  for all using (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  )
  with check (
    public.is_super_admin()
    or (public.current_client_brand() is null and auth.role() = 'authenticated')
  );

drop policy if exists "user_signatures_read" on public.user_signatures;

create policy "user_signatures_read" on public.user_signatures
  for select using (
    public.is_super_admin()
    or lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    or auth.role() = 'authenticated'
  );

drop policy if exists "user_signatures_write" on public.user_signatures;

create policy "user_signatures_write" on public.user_signatures
  for all using (
    public.is_super_admin()
    or lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
  with check (
    public.is_super_admin()
    or lower(owner_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- Schema & Table Privileges (RLS policies below still enforce strict per-role access)
grant usage on schema public to anon, authenticated;

grant select on public.subsidiaries, public.document_settings, public.landing_portfolios to anon, authenticated;

grant select on public.system_configs to anon, authenticated;

grant insert, update, delete on public.subsidiaries, public.document_settings, public.landing_portfolios to authenticated;

grant select, insert, update, delete on public.app_users, public.clients, public.content_calendar, public.media_assets, public.portal_records, public.client_incidents, public.finance_records, public.kol_details, public.workspace_chats, public.document_validations to authenticated;

grant insert, update, delete on public.system_configs to authenticated;

grant insert on public.contact_inquiries to anon, authenticated;

grant select on public.contact_inquiries to authenticated;

grant select, insert, update, delete on public.client_recommendations, public.client_monitoring to authenticated;

grant select, insert, update, delete on public.visit_schedules to authenticated;

grant select, insert, update, delete on public.user_signatures to authenticated;

-- server_state is server-only: explicit grants (no reliance on Supabase default privileges).
revoke all on public.server_state from anon, authenticated;
grant select, insert, update, delete on public.server_state to service_role;
