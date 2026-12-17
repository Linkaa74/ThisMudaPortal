-- Enable Row Level Security on every application table.

-- Enable Row Level Security
alter table public.app_users enable row level security;

alter table public.clients enable row level security;

alter table public.system_configs enable row level security;

alter table public.content_calendar enable row level security;

alter table public.media_assets enable row level security;

alter table public.portal_records enable row level security;

alter table public.contact_inquiries enable row level security;

alter table public.subsidiaries enable row level security;

alter table public.client_incidents enable row level security;

alter table public.finance_records enable row level security;

alter table public.kol_details enable row level security;

alter table public.document_settings enable row level security;

alter table public.landing_portfolios enable row level security;

alter table public.workspace_chats enable row level security;

alter table public.document_validations enable row level security;

alter table public.client_recommendations enable row level security;

alter table public.client_monitoring enable row level security;

alter table public.visit_schedules enable row level security;

alter table public.user_signatures enable row level security;

alter table public.server_state enable row level security;
