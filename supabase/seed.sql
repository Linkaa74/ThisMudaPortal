-- Non-secret bootstrap data. Contains NO passwords. app_users rows are an email WHITELIST/role map:
-- an account only works after the same email is created in Supabase Auth (see SUPABASE_SETUP.md).
-- REPLACE the admin emails below with your own before running in production.

-- Seed default Director (SUPER_ADMIN) & starter accounts
insert into public.app_users (email, name, full_name, employee_id, bio, role, portal_role_id, client_id, brand, position_title, active)
values
  ('ariqoh@direktur.id', 'Ariqoh', 'Ariqoh Salma', 'MG-DIR-001', 'Direktur Utama Muda Group — memimpin strategi agensi, pengawasan operasional lintas klien, dan persetujuan akhir.', 'SUPER_ADMIN', 'direktur', '', null, 'Direktur Utama', true),
  ('sekretaris@upsociety.id', 'Sekretaris', 'Sekretaris Muda Group', 'MG-SEK-002', 'Sekretaris & Keuangan — mengelola administrasi pembayaran, kas operasional, dan validasi dokumen resmi.', 'SEKRETARIS', 'sekretaris', '', null, 'Sekretaris', true),
  ('okta@manajemen.id', 'Okta Wijaya', 'Okta Wijaya', 'MG-MOP-002', '', 'MANAJER_OPERASIONAL', 'manajer', '', null, 'Manajer Operasional', true),
  ('samudra@konten.id', 'Samudra Pratama', 'Samudra Pratama', 'MG-KNT-003', '', 'CONTENT_CREATOR', 'pic_konten', '', null, 'Content Creator', true),
  ('rizky@live.id', 'Rizky Ramadhan', 'Rizky Ramadhan', 'MG-LIV-004', '', 'LIVE', 'pic_live', '', null, 'Talent Live', true),
  ('dinda@talentvideo.id', 'Dinda Maharani', 'Dinda Maharani', 'MG-TVD-005', '', 'CONTENT_CREATOR', 'talent_video', '', null, 'Talent Video', true),
  ('arofi@desain.id', 'Arofi Nugroho', 'Arofi Nugroho', 'MG-DSN-006', '', 'GRAPHIC_DESIGN', 'pic_desain', '', null, 'Graphic Design', true),
  ('faiza@kol.id', 'Faiza Azzahra', 'Faiza Azzahra', 'MG-KOL-007', '', 'KOL', 'pic_kol', '', null, 'KOL Specialist', true),
  ('nadia@mc.id', 'Nadia Kusuma', 'Nadia Kusuma', 'MG-MKC-008', '', 'MARCOM', 'pic_mc', '', null, 'PIC Marketing Communication', true),
  ('bagas@admin.id', 'Bagas Pratama', 'Bagas Pratama', 'MG-ADM-009', '', 'ADMIN_HANDLING', 'admin_handling', '', null, 'Admin Handling', true),
  ('klien.alto@demo.test', 'Tim Klien Alto', 'Tim Klien Alto', '', '', 'Client', 'klien', 'alto', 'Alto', 'Klien Partner Alto', true),
  ('klien.neabeauty@demo.test', 'Tim Klien Nea Beauty', 'Tim Klien Nea Beauty', '', '', 'Client', 'klien', 'neabeauty', 'Nea Beauty', 'Klien Partner Nea Beauty', true),
  ('klien.milkypedia@demo.test', 'Tim Klien Milkypedia', 'Tim Klien Milkypedia', '', '', 'Client', 'klien', 'milkypedia', 'Milkypedia', 'Klien Partner Milkypedia', true),
  ('klien.trily@demo.test', 'Tim Klien Trily', 'Tim Klien Trily', '', '', 'Client', 'klien', 'trily', 'Trily', 'Klien Partner Trily', true)
on conflict (email) do nothing;

-- Seed default Clients & Service Scopes
insert into public.clients (id, name, status, service_scopes, address, pic_contact, brand_notes, operational_details, payroll_budget, payroll_acc_status)
values
  ('alto', 'Alto', 'ACTIVE', '["Integrasi Penuh"]'::jsonb, '', '', 'Fokus kampanye produk footwear & official store.', 'Paket Auto Pilot · Integrasi Penuh', 0, false),
  ('neabeauty', 'Nea Beauty', 'ACTIVE', '["Integrasi Penuh"]'::jsonb, '', '', 'Fokus konten edukasi skincare, live commerce, dan mitigasi risiko akun.', 'Paket Exclusive · Integrasi Penuh', 0, false),
  ('milkypedia', 'Milkypedia', 'ACTIVE', '["Integrasi Penuh"]'::jsonb, '', '', 'Konten F&B ceria, reels resep, dan KOL lokal.', 'Paket Starting · Integrasi Penuh', 0, false),
  ('trily', 'Trily', 'ACTIVE', '["Integrasi Penuh"]'::jsonb, '', '', 'Fokus fashion harian dan sesi live shopping.', 'Paket Auto Pilot · Integrasi Penuh', 0, false)
on conflict (id) do nothing;

-- Seed default Subsidiaries (Anak Perusahaan & Entitas; di #/peran Alto tetap disembunyikan dari link portal)
insert into public.subsidiaries (id, name, mark, logo_url, dark_badge, description, href, link_label, is_external, is_active, sort_order)
values
  ('upsociety', 'Upsociety', 'U', 'brand/logo-upsociety.png', false, 'Social media specialist: pengelolaan media sosial klien, perusahaan, dan kreator.', '#/upsociety', 'Lihat portofolio', false, true, 1),
  ('beerdy', 'Beerdy', 'B', '/public/assets/aistudio/20261130_011638_9df387d6.png', true, 'Digital management tools and ecosystem.', 'http://beerdy.my.id/', 'Kunjungi situs', true, true, 2),
  ('econ', 'Econ', 'E', 'logos/sub-econ-navy.png', false, '', 'http://miduconnect.rf.gd/', 'Kunjungi situs', true, true, 3),
  ('mipo', 'Mipo', 'M', 'logos/sub-mipo-navy.png', false, '', '', '', false, true, 4),
  ('alto-indonesia', 'Alto Indonesia', 'A', 'logos/alto.png', false, 'Distributor resmi produk Alto & pengelolaan official store.', '#/portofolio/alto', 'Lihat portofolio', false, true, 5)
on conflict (id) do nothing;

-- Seed default Dynamic System Configs
insert into public.system_configs (key, value, updated_by)
values
  ('navOrder', '["ringkasan","konten","video","live","kol","kalender","visit","uploads","performa","risiko","riwayat","pantau","infoclient","dataklien","karyawan","bayar","pph","surat","validasi","chat","pengaturan","admin"]'::jsonb, 'ariqoh@direktur.id'),
  ('dashboardWidgets', '[{"id":"stats","label":"Kartu Ringkasan KPI","enabled":true},{"id":"planner_notice","label":"Informasi Tambahan & Batas Waktu","enabled":true},{"id":"alerts","label":"Peringatan & Tindak Lanjut","enabled":true},{"id":"charts","label":"Grafik Performa & Funnel","enabled":true},{"id":"role_extra","label":"Ringkasan Operasional Tambahan","enabled":true}]'::jsonb, 'ariqoh@direktur.id'),
  ('wa_payroll_template', '"Halo {nama} ({posisi}),\n\nBerikut rincian gaji Anda bulan ini:\n{rincian}\nTotal Gaji Diterima: {total}\n\nTerima kasih,\nMuda Group"'::jsonb, 'ariqoh@direktur.id')
on conflict (key) do nothing;

-- Seed default Editorial Landing Portfolios (Photography / Illustration only, zero logos)
insert into public.landing_portfolios (id, client_name, category, title, summary, image_url, href, external_url, metrics_highlight, sort_order, is_active)
values
  ('pf-milkypedia', 'Milkypedia', 'Konten & Kampanye F&B', 'Milkypedia Reels & Promo Launch', 'Pertumbuhan audiens organik serta aktivasi kreator kuliner.', '/src/assets/images/portfolio_fnb_campaign_1796360889341.webp', '#/portofolio/milkypedia', '#/portofolio/milkypedia', '+140% Reach', 1, true),
  ('pf-neabeauty', 'Nea Beauty', 'Skincare Live & Konten', 'Nea Beauty Live Commerce', 'Edukasi bahan aktif skincare dan konversi sesi siaran harian.', '/src/assets/images/portfolio_beauty_campaign_1796360889667.webp', '#/portofolio/neabeauty', '#/portofolio/neabeauty', '+88% Checkout', 2, true),
  ('pf-trily', 'Trily', 'Fashion & Short Video', 'Trily Daily Collection', 'Produksi video pendek gaya hidup dan katalog sosial.', '/src/assets/images/portfolio_trily_lifestyle_1797243070468.webp', '#/portofolio/trily', '#/portofolio/trily', '3.2x Engagement', 3, true),
  ('pf-intowncell', 'Intowncell', 'Ritel & Performance', 'Intowncell Tech Showcase', 'Konten review gadget dan kampanye promo regional.', '/src/assets/images/portfolio_intowncell_tech_1797243071172.webp', '#/portofolio/intowncell', '#/portofolio/intowncell', '+65% Leads', 4, true),
  ('pf-kominfo', 'Kominfo', 'Komunikasi Publik', 'Kampanye Informasi Digital', 'Produksi aset grafis dan distribusi konten edukasi publik.', '/src/assets/images/portfolio_kominfo_literacy_1797243071663.webp', '#kontak', '#kontak', 'Publik Terjangkau', 5, true),
  ('pf-alto', 'Alto', 'Official Store Growth', 'Alto Footwear Digital Launch', 'Konten produk terstruktur dan katalog marketplace resmi.', '/src/assets/images/portfolio_alto_urban_1797243072043.webp', '#/portofolio/alto', '#/portofolio/alto', '+110% Views', 6, true)
on conflict (id) do nothing;

insert into public.document_settings (id, company_name, letterhead_logo_url, address, contact_line, updated_by)
values (
  'default',
  'PT Muda Utama Teknologi (Muda Group)',
  '',
  'Jl. Bandarasri No. 33 (Urspace), Ngoro, Kab. Mojokerto · Surabaya · Malang',
  'Email: hallomuda@gmail.com · WhatsApp: 088991783835',
  'ariqoh@direktur.id'
)
on conflict (id) do nothing;

-- 2. Kembalikan Alto Indonesia hanya di Anak Perusahaan (tautan portal #/peran tetap mengecualikan Alto) & sinkronkan entitas aktif
insert into public.subsidiaries (id, name, mark, logo_url, dark_badge, description, href, link_label, is_external, is_active, sort_order)
values
  ('upsociety', 'Upsociety', 'U', 'brand/logo-upsociety.png', false, 'Social media specialist: pengelolaan media sosial klien, perusahaan, dan kreator.', '#/upsociety', 'Lihat portofolio', false, true, 1),
  ('beerdy', 'Beerdy', 'B', '/public/assets/aistudio/20261130_011638_9df387d6.png', true, 'Digital management tools and ecosystem.', 'http://beerdy.my.id/', 'Kunjungi situs', true, true, 2),
  ('econ', 'Econ', 'E', 'logos/sub-econ-navy.png', false, '', 'http://miduconnect.rf.gd/', 'Kunjungi situs', true, true, 3),
  ('mipo', 'Mipo', 'M', 'logos/sub-mipo-navy.png', false, '', '', '', false, true, 4),
  ('alto-indonesia', 'Alto Indonesia', 'A', 'logos/alto.png', false, 'Distributor resmi produk Alto & pengelolaan official store.', '#/portofolio/alto', 'Lihat portofolio', false, true, 5)
on conflict (id) do nothing;

-- 3. Seed & perbarui gambar Portofolio Karya Pilihan (gunakan foto/ilustrasi editorial, bukan logo klien)
insert into public.landing_portfolios (id, client_name, category, title, summary, image_url, href, external_url, metrics_highlight, sort_order, is_active)
values
  ('pf-milkypedia', 'Milkypedia', 'Konten & Kampanye F&B', 'Milkypedia Reels & Promo Launch', 'Pertumbuhan audiens organik serta aktivasi kreator kuliner.', '/src/assets/images/portfolio_fnb_campaign_1796360889341.webp', '#/portofolio/milkypedia', '#/portofolio/milkypedia', '+140% Reach', 1, true),
  ('pf-neabeauty', 'Nea Beauty', 'Skincare Live & Konten', 'Nea Beauty Live Commerce', 'Edukasi bahan aktif skincare dan konversi sesi siaran harian.', '/src/assets/images/portfolio_beauty_campaign_1796360889667.webp', '#/portofolio/neabeauty', '#/portofolio/neabeauty', '+88% Checkout', 2, true),
  ('pf-trily', 'Trily', 'Fashion & Short Video', 'Trily Daily Collection', 'Produksi video pendek gaya hidup dan katalog sosial.', '/src/assets/images/portfolio_trily_lifestyle_1797243070468.webp', '#/portofolio/trily', '#/portofolio/trily', '3.2x Engagement', 3, true),
  ('pf-intowncell', 'Intowncell', 'Ritel & Performance', 'Intowncell Tech Showcase', 'Konten review gadget dan kampanye promo regional.', '/src/assets/images/portfolio_intowncell_tech_1797243071172.webp', '#/portofolio/intowncell', '#/portofolio/intowncell', '+65% Leads', 4, true),
  ('pf-kominfo', 'Kominfo', 'Komunikasi Publik', 'Kampanye Informasi Digital', 'Produksi aset grafis dan distribusi konten edukasi publik.', '/src/assets/images/portfolio_kominfo_literacy_1797243071663.webp', '#kontak', '#kontak', 'Publik Terjangkau', 5, true),
  ('pf-alto', 'Alto', 'Official Store Growth', 'Alto Footwear Digital Launch', 'Konten produk terstruktur dan katalog marketplace resmi.', '/src/assets/images/portfolio_alto_urban_1797243072043.webp', '#/portofolio/alto', '#/portofolio/alto', '+110% Views', 6, true)
on conflict (id) do nothing;

-- 4. Pastikan akun admin_handling & canonical RBAC roles tersinkron di app_users
insert into public.app_users (email, name, full_name, employee_id, bio, role, portal_role_id, client_id, brand, position_title, active)
values
  ('bagas@admin.id', 'Bagas Pratama', 'Bagas Pratama', 'MG-ADM-009', '', 'ADMIN_HANDLING', 'admin_handling', '', null, 'Admin Handling', true)
on conflict (email) do nothing;

-- 5. Pastikan navOrder menyertakan menu 'visit' (Kalender Visit)
insert into public.system_configs (key, value, updated_by)
values (
  'navOrder',
  '["ringkasan","konten","video","live","kol","kalender","visit","uploads","performa","risiko","riwayat","pantau","infoclient","dataklien","karyawan","bayar","pph","surat","validasi","chat","pengaturan","admin"]'::jsonb,
  'ariqoh@direktur.id'
)
on conflict (key) do nothing;

-- Normalize legacy Neabeauty name cleanly & sync client_id if empty
update public.clients set name = 'Nea Beauty' where lower(replace(name, ' ', '')) = 'neabeauty';

update public.app_users set brand = 'Nea Beauty' where lower(replace(coalesce(brand, ''), ' ', '')) = 'neabeauty';

update public.app_users set client_id = lower(regexp_replace(coalesce(brand, ''), '[^a-zA-Z0-9]+', '', 'g')) where role = 'Client' and coalesce(client_id, '') = '' and coalesce(brand, '') <> '';

update public.landing_portfolios set
  image_url = case id
    when 'pf-milkypedia' then '/src/assets/images/portfolio_fnb_campaign_1796360889341.webp'
    when 'pf-neabeauty' then '/src/assets/images/portfolio_beauty_campaign_1796360889667.webp'
    when 'pf-trily' then '/src/assets/images/portfolio_trily_lifestyle_1797243070468.webp'
    when 'pf-intowncell' then '/src/assets/images/portfolio_intowncell_tech_1797243071172.webp'
    when 'pf-kominfo' then '/src/assets/images/portfolio_kominfo_literacy_1797243071663.webp'
    when 'pf-alto' then '/src/assets/images/portfolio_alto_urban_1797243072043.webp'
    else '/src/assets/images/portfolio_studio_production_1796360890934.webp'
  end,
  updated_at = now()
where image_url = '' or image_url ilike 'logos/%' or image_url ilike '%/logos/%';

update public.app_users
set role = case portal_role_id
  when 'direktur' then 'SUPER_ADMIN'
  when 'sekretaris' then 'SEKRETARIS'
  when 'manajer' then 'MANAJER_OPERASIONAL'
  when 'pic_konten' then 'CONTENT_CREATOR'
  when 'talent_video' then 'CONTENT_CREATOR'
  when 'pic_live' then 'LIVE'
  when 'pic_desain' then 'GRAPHIC_DESIGN'
  when 'pic_kol' then 'KOL'
  when 'pic_mc' then 'MARCOM'
  when 'admin_handling' then 'ADMIN_HANDLING'
  else role
end
where role = 'PIC'
  and portal_role_id in ('direktur','sekretaris','manajer','pic_konten','talent_video','pic_live','pic_desain','pic_kol','pic_mc','admin_handling');

update public.system_configs
set value = (
  select jsonb_agg(elem)
  from (
    select value as elem, ordinality as ord
    from jsonb_array_elements(public.system_configs.value) with ordinality
    union all
    select '"visit"'::jsonb as elem, 6.5 as ord
  ) sub
),
updated_at = now()
where key = 'navOrder'
  and jsonb_typeof(value) = 'array'
  and not (value @> '["visit"]'::jsonb);
