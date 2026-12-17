-- Core application tables (PKs, defaults, CHECK constraints).

-- 1. RBAC Whitelist & User Profiles
create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  full_name text not null default '',
  avatar_url text not null default '',
  employee_id text not null default '',
  bio text not null default '',
  role text not null check (role in ('SUPER_ADMIN', 'SEKRETARIS', 'MANAJER_OPERASIONAL', 'GRAPHIC_DESIGN', 'CONTENT_CREATOR', 'LIVE', 'KOL', 'ADMIN_HANDLING', 'MARCOM', 'PIC', 'Client')),
  portal_role_id text not null default 'pic_konten',
  client_id text not null default '',
  brand text,
  position_title text,
  wa_number text not null default '',
  allowed_submenus jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Detailed Client Records & Director Payroll Allocation
create table if not exists public.clients (
  id text primary key,
  name text not null,
  email text not null default '',
  phone text not null default '',
  wa_number text not null default '',
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'PROSPECT')),
  service_scopes jsonb not null default '["Integrasi Penuh"]'::jsonb,
  address text not null default '',
  pic_contact text not null default '',
  brand_notes text not null default '',
  operational_details text not null default '',
  payroll_budget numeric not null default 0,
  payroll_acc_status boolean not null default false,
  payroll_acc_by text,
  payroll_acc_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Dynamic Navigation & Dashboard Configs
create table if not exists public.system_configs (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);

-- 4. Unified Content Calendar (Visible to PIC, Client, SUPER_ADMIN)
create table if not exists public.content_calendar (
  id text primary key,
  brand text not null,
  date date not null,
  deadline date,
  time text not null default '12:00',
  platform text not null default 'Instagram',
  platforms jsonb not null default '["Instagram"]'::jsonb,
  content_pillar text not null default 'Awareness',
  content_type text not null default 'Video',
  title text not null,
  concept text not null default '',
  concept_flow text not null default '',
  manager_reference text not null default '',
  status text not null default 'YELLOW' check (status in ('GREEN', 'YELLOW', 'RED')),
  caption text not null default '',
  hashtags text not null default '',
  reference_link text not null default '',
  reference_media_url text not null default '',
  pic_email text not null,
  owner_id text,
  thumbnail_url text,
  hd_file_url text,
  client_feedback_email text,
  client_feedback_brand text,
  client_revision_note text,
  client_feedback_note text,
  client_feedback_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. PIC Workspace Records & Media Assets (Strict pic_email Isolation)
create table if not exists public.media_assets (
  id text primary key,
  collection text not null default 'uploads',
  brand text not null,
  title text not null,
  kind text not null default 'image',
  pic_email text not null,
  owner_id text,
  thumbnail_url text,
  hd_file_url text,
  storage_path text,
  size_bytes bigint not null default 0,
  annual_refresh_acc boolean not null default false,
  annual_refresh_acc_by text,
  annual_refresh_acc_at timestamptz,
  has_signature boolean not null default false,
  signature_hash text not null default '',
  signature_signer text not null default '',
  signature_role text not null default '',
  signature_qr_payload text not null default '',
  signature_data_url text not null default '',
  signature_validated_at timestamptz,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Shared Workspace Snapshot & Public Contact Inquiries
create table if not exists public.portal_records (
  id text primary key,
  scope text not null,
  pic_email text,
  brand text,
  payload jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);

create table if not exists public.contact_inquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  service text,
  message text not null,
  created_at timestamptz not null default now()
);

-- 7. Subsidiaries (Anak Perusahaan — CRUD oleh SUPER_ADMIN, tampil di Landing & Portal)
create table if not exists public.subsidiaries (
  id text primary key,
  name text not null,
  mark text not null default '',
  logo_url text not null default '',
  dark_badge boolean not null default false,
  description text not null default '',
  href text not null default '',
  link_label text not null default '',
  is_external boolean not null default false,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. Client Incidents & Risk Logs (Difilter per Klien)
create table if not exists public.client_incidents (
  id text primary key,
  client_id text not null default '',
  brand text not null,
  pic_email text not null default '',
  session_id text not null default '',
  category text not null default 'human_error',
  platform text not null default '',
  session_date date,
  analysis text not null default '',
  evidence_url text not null default '',
  severity text not null default 'medium',
  status text not null default 'open',
  handover_requested boolean not null default false,
  handover_approved_by_client boolean not null default false,
  client_handover_feedback text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 9. Finance & Payment History (Direktur & Sekretaris)
create table if not exists public.finance_records (
  id text primary key,
  record_type text not null default 'expense',
  brand text not null default 'Umum',
  category text not null default 'Operasional',
  title text not null,
  amount numeric not null default 0,
  date date not null default current_date,
  status text not null default 'Lunas',
  pic_email text not null default '',
  notes text not null default '',
  payload jsonb not null default '{}'::jsonb,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 10. KOL Campaign Details (Manual & Excel/CSV Import)
create table if not exists public.kol_details (
  id text primary key,
  campaign_id text not null default '',
  brand text not null default 'Alto',
  kol_name text not null,
  platform text not null default 'Instagram',
  profile_link text not null default '',
  contact_number text not null default '',
  fee numeric not null default 0,
  status text not null default 'Aktif',
  pic_email text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 11. Company Letterhead & Document Logo Settings
create table if not exists public.document_settings (
  id text primary key default 'default',
  company_name text not null default 'PT Muda Utama Teknologi (Muda Group)',
  letterhead_logo_url text not null default '',
  address text not null default 'Jl. Bandarasri No. 33 (Urspace), Ngoro, Kab. Mojokerto · Surabaya · Malang',
  contact_line text not null default 'Email: hallomuda@gmail.com · WhatsApp: 088991783835',
  updated_by text,
  updated_at timestamptz not null default now()
);

-- 12. Landing Page Portfolios Showcase (Editable by SUPER_ADMIN)
create table if not exists public.landing_portfolios (
  id text primary key,
  client_name text not null,
  category text not null default 'Digital Campaign',
  title text not null,
  summary text not null default '',
  image_url text not null default '',
  href text not null default '',
  external_url text not null default '',
  metrics_highlight text not null default '',
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 13. Real-time Workspace Room Chat
create table if not exists public.workspace_chats (
  id text primary key,
  room_id text not null default 'global',
  sender_email text not null,
  sender_name text not null,
  sender_role text not null default 'PIC',
  avatar_url text not null default '',
  message text not null,
  attachment_url text not null default '',
  mentions jsonb not null default '[]'::jsonb,
  is_edited boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 14. Digital Document Validations & Signature Stamps
create table if not exists public.document_validations (
  id text primary key,
  doc_id text not null default '',
  doc_type text not null default 'Surat Resmi',
  doc_title text not null,
  doc_number text not null default '',
  signer_name text not null,
  signer_role text not null default '',
  signer_email text not null default '',
  signature_data_url text not null,
  verification_hash text not null,
  status text not null default 'TERVALIDASI',
  note text not null default '',
  validated_at timestamptz not null default now()
);

-- 16. Informasi Client: Rekomendasi & Monitoring per Klien
create table if not exists public.client_recommendations (
  id text primary key,
  client_id text not null default '',
  brand text not null,
  recommendation text not null,
  rec_date date not null default current_date,
  source text not null default 'Manual',
  pic_email text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.client_monitoring (
  id text primary key,
  client_id text not null default '',
  brand text not null,
  metric_name text not null,
  metric_value text not null default '',
  mon_date date not null default current_date,
  source text not null default 'Manual',
  pic_email text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 17. Kalender Visit Lokasi (Terintegrasi dengan Kalender PIC & Klien)
create table if not exists public.visit_schedules (
  id text primary key,
  visit_date date not null,
  visit_time text not null default '10:00',
  brand text not null,
  client_id text not null default '',
  location text not null default '',
  pic_name text not null default '',
  pic_email text not null default '',
  purpose text not null default '',
  status text not null default 'YELLOW',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 18. Koleksi Tanda Tangan Digital per Akun (Dapat Ditambah, Dihapus, & Diterapkan ke Laporan/Surat)
create table if not exists public.user_signatures (
  id text primary key,
  owner_email text not null,
  label text not null default 'TTD Utama',
  signer_name text not null default '',
  signer_role text not null default '',
  signature_data_url text not null,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
