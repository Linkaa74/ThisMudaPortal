-- Indexes (existing + lookups used by RLS predicates).

create index if not exists idx_app_users_lower_email on public.app_users (lower(email));

create index if not exists idx_content_calendar_brand_date on public.content_calendar (brand, date);

create index if not exists idx_media_assets_pic_created on public.media_assets (lower(pic_email), created_at);

create index if not exists idx_client_incidents_brand on public.client_incidents (lower(brand), created_at desc);

create index if not exists idx_finance_records_date on public.finance_records (date desc, created_at desc);

create index if not exists idx_kol_details_brand on public.kol_details (lower(brand), created_at desc);

create index if not exists idx_workspace_chats_room_created on public.workspace_chats (room_id, created_at desc);

create index if not exists idx_client_recommendations_brand on public.client_recommendations (lower(brand), rec_date desc);

create index if not exists idx_client_monitoring_brand on public.client_monitoring (lower(brand), mon_date desc);

create index if not exists idx_visit_schedules_date on public.visit_schedules (visit_date, brand);

create index if not exists idx_user_signatures_owner on public.user_signatures (lower(owner_email), is_default desc, updated_at desc);

create index if not exists idx_content_calendar_pic on public.content_calendar (lower(pic_email));

create index if not exists idx_portal_records_scope on public.portal_records (scope, lower(coalesce(pic_email, '')));

create index if not exists idx_server_state_updated on public.server_state (updated_at desc);
