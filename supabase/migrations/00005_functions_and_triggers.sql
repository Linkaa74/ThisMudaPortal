-- RBAC helper functions and automatic updated_at / version triggers.

-- Helper RBAC Functions
create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      and role = 'SUPER_ADMIN'
      and active = true
  );
$$;

create or replace function public.current_client_brand()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select brand from public.app_users
  where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and role = 'Client'
    and active = true
  limit 1;
$$;

create or replace function public.current_client_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(client_id, '') from public.app_users
  where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and role = 'Client'
    and active = true
  limit 1;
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
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      and role in ('SUPER_ADMIN', 'SEKRETARIS')
      and active = true
  );
$$;

drop trigger if exists trg_app_users_updated_at on public.app_users;
create trigger trg_app_users_updated_at before update on public.app_users for each row execute function public.set_updated_at();

drop trigger if exists trg_clients_updated_at on public.clients;
create trigger trg_clients_updated_at before update on public.clients for each row execute function public.set_updated_at();

drop trigger if exists trg_system_configs_updated_at on public.system_configs;
create trigger trg_system_configs_updated_at before update on public.system_configs for each row execute function public.set_updated_at();

drop trigger if exists trg_content_calendar_updated_at on public.content_calendar;
create trigger trg_content_calendar_updated_at before update on public.content_calendar for each row execute function public.set_updated_at();

drop trigger if exists trg_media_assets_updated_at on public.media_assets;
create trigger trg_media_assets_updated_at before update on public.media_assets for each row execute function public.set_updated_at();

drop trigger if exists trg_portal_records_updated_at on public.portal_records;
create trigger trg_portal_records_updated_at before update on public.portal_records for each row execute function public.set_updated_at();

drop trigger if exists trg_subsidiaries_updated_at on public.subsidiaries;
create trigger trg_subsidiaries_updated_at before update on public.subsidiaries for each row execute function public.set_updated_at();

drop trigger if exists trg_client_incidents_updated_at on public.client_incidents;
create trigger trg_client_incidents_updated_at before update on public.client_incidents for each row execute function public.set_updated_at();

drop trigger if exists trg_finance_records_updated_at on public.finance_records;
create trigger trg_finance_records_updated_at before update on public.finance_records for each row execute function public.set_updated_at();

drop trigger if exists trg_kol_details_updated_at on public.kol_details;
create trigger trg_kol_details_updated_at before update on public.kol_details for each row execute function public.set_updated_at();

drop trigger if exists trg_document_settings_updated_at on public.document_settings;
create trigger trg_document_settings_updated_at before update on public.document_settings for each row execute function public.set_updated_at();

drop trigger if exists trg_landing_portfolios_updated_at on public.landing_portfolios;
create trigger trg_landing_portfolios_updated_at before update on public.landing_portfolios for each row execute function public.set_updated_at();

drop trigger if exists trg_workspace_chats_updated_at on public.workspace_chats;
create trigger trg_workspace_chats_updated_at before update on public.workspace_chats for each row execute function public.set_updated_at();

drop trigger if exists trg_client_recommendations_updated_at on public.client_recommendations;
create trigger trg_client_recommendations_updated_at before update on public.client_recommendations for each row execute function public.set_updated_at();

drop trigger if exists trg_client_monitoring_updated_at on public.client_monitoring;
create trigger trg_client_monitoring_updated_at before update on public.client_monitoring for each row execute function public.set_updated_at();

drop trigger if exists trg_visit_schedules_updated_at on public.visit_schedules;
create trigger trg_visit_schedules_updated_at before update on public.visit_schedules for each row execute function public.set_updated_at();

drop trigger if exists trg_user_signatures_updated_at on public.user_signatures;
create trigger trg_user_signatures_updated_at before update on public.user_signatures for each row execute function public.set_updated_at();

drop trigger if exists trg_server_state_updated_at on public.server_state;
create trigger trg_server_state_updated_at before update on public.server_state for each row execute function public.set_updated_at();

drop trigger if exists trg_content_calendar_version on public.content_calendar;
create trigger trg_content_calendar_version before update on public.content_calendar for each row execute function public.bump_row_version();

drop trigger if exists trg_portal_records_version on public.portal_records;
create trigger trg_portal_records_version before update on public.portal_records for each row execute function public.bump_row_version();

drop trigger if exists trg_workspace_chats_version on public.workspace_chats;
create trigger trg_workspace_chats_version before update on public.workspace_chats for each row execute function public.bump_row_version();

drop trigger if exists trg_media_assets_version on public.media_assets;
create trigger trg_media_assets_version before update on public.media_assets for each row execute function public.bump_row_version();

drop trigger if exists trg_clients_version on public.clients;
create trigger trg_clients_version before update on public.clients for each row execute function public.bump_row_version();

drop trigger if exists trg_finance_records_version on public.finance_records;
create trigger trg_finance_records_version before update on public.finance_records for each row execute function public.bump_row_version();

drop trigger if exists trg_kol_details_version on public.kol_details;
create trigger trg_kol_details_version before update on public.kol_details for each row execute function public.bump_row_version();

drop trigger if exists trg_visit_schedules_version on public.visit_schedules;
create trigger trg_visit_schedules_version before update on public.visit_schedules for each row execute function public.bump_row_version();

drop trigger if exists trg_client_incidents_version on public.client_incidents;
create trigger trg_client_incidents_version before update on public.client_incidents for each row execute function public.bump_row_version();

drop trigger if exists trg_server_state_version on public.server_state;
create trigger trg_server_state_version before update on public.server_state for each row execute function public.bump_row_version();
