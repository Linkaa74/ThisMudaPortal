-- Realtime: full row images (needed for UPDATE/DELETE payloads + RLS-filtered delivery) and publication membership.
alter table public.app_users replica identity full;
alter table public.clients replica identity full;
alter table public.system_configs replica identity full;
alter table public.content_calendar replica identity full;
alter table public.media_assets replica identity full;
alter table public.portal_records replica identity full;
alter table public.subsidiaries replica identity full;
alter table public.client_incidents replica identity full;
alter table public.finance_records replica identity full;
alter table public.kol_details replica identity full;
alter table public.document_settings replica identity full;
alter table public.landing_portfolios replica identity full;
alter table public.workspace_chats replica identity full;
alter table public.document_validations replica identity full;
alter table public.client_recommendations replica identity full;
alter table public.client_monitoring replica identity full;
alter table public.visit_schedules replica identity full;
alter table public.user_signatures replica identity full;

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array[
    'app_users',
    'clients',
    'system_configs',
    'content_calendar',
    'media_assets',
    'portal_records',
    'subsidiaries',
    'client_incidents',
    'finance_records',
    'kol_details',
    'document_settings',
    'landing_portfolios',
    'workspace_chats',
    'document_validations',
    'client_recommendations',
    'client_monitoring',
    'visit_schedules',
    'user_signatures'
  ] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
