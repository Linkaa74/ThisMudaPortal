-- Server-side state store (replaces per-instance JSON files on Vercel) and row versions.

-- Key/value store used ONLY by the server (service-role key). RLS is enabled with no policies,
-- so anon/authenticated clients cannot read it (it holds invoices, WhatsApp token, shared portal state).
create table if not exists public.server_state (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_by text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.content_calendar add column if not exists version integer not null default 1;

alter table public.portal_records add column if not exists version integer not null default 1;

alter table public.workspace_chats add column if not exists version integer not null default 1;

alter table public.media_assets add column if not exists version integer not null default 1;

alter table public.clients add column if not exists version integer not null default 1;

alter table public.finance_records add column if not exists version integer not null default 1;

alter table public.kol_details add column if not exists version integer not null default 1;

alter table public.visit_schedules add column if not exists version integer not null default 1;

alter table public.client_incidents add column if not exists version integer not null default 1;
