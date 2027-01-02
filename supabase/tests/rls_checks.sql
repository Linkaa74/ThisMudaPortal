-- Behavioral RLS / trigger checks. Runs inside a transaction and rolls back (leaves no data).
begin;
create or replace function pg_temp.cnt(p_role text, p_email text, p_sql text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role, 'email', p_email)::text, true);
  execute format('set local role %I', p_role);
  begin
    execute 'select count(*) from (' || p_sql || ') q' into n;
  exception when insufficient_privilege then n := -1;  -- denied at GRANT level
  end;
  execute 'reset role';
  return n;
end $$;
create or replace function pg_temp.ok(p_name text, p_cond boolean) returns void language plpgsql as $$
begin
  if not p_cond then raise exception 'RLS CHECK FAILED: %', p_name; end if;
  raise notice 'ok  - %', p_name;
end $$;

-- fixtures (as superuser, bypass RLS)
insert into clients (id, name, status) values
  ('ca', 'BrandA', 'ACTIVE'),
  ('cb', 'BrandB', 'ACTIVE'),
  ('cc', 'BrandC', 'ACTIVE') on conflict (id) do nothing;
insert into app_users (email,name,role,portal_role_id,client_id,brand,active) values
  ('pic1@test.id','Pic','PIC','pic_konten','',null,true),
  ('clienta@test.id','CA','Client','klien','ca','BrandA',true),
  ('clientb@test.id','CB','Client','klien','cb','BrandB',true),
  ('clientmulti@test.id','CM','Client','klien','ca','BrandA',true) on conflict (email) do nothing;
insert into user_clients (user_id, client_id)
  select u.id, cid from app_users u, unnest(array['ca','cb']) as cid
  where u.email = 'clientmulti@test.id' on conflict do nothing;
insert into content_calendar (id,brand,date,title,pic_email) values
  ('t-a','BrandA',current_date,'A','pic1@test.id'),
  ('t-b','BrandB',current_date,'B','pic1@test.id'),
  ('t-c','BrandC',current_date,'C','pic1@test.id');
insert into finance_records (id,title,amount) values ('t-f','Fin',1);
insert into server_state (key,value) values ('t-secret','{"token":"x"}');
insert into portal_records (id,scope,pic_email,payload) values
  ('shared_ext_snapshot','ext_shared',null,'{"employees":[{"name":"Secret"}]}'),
  ('shared_tp_snapshot','tp_shared',null,'{"scheduledPosts":[]}');
insert into workspace_chats (id,room_id,sender_email,sender_name,message) values
  ('ch-a','#klien-branda','clienta@test.id','CA','Halo A'),
  ('ch-b','#klien-brandb','clientb@test.id','CB','Halo B'),
  ('ch-g','#global-tim','pic1@test.id','Pic','Halo Global');
insert into user_signatures (id,owner_email,label,signature_data_url) values
  ('sig-dir','ariqoh@direktur.id','TTD Dir','data:image/png;base64,AA=='),
  ('sig-pic','pic1@test.id','TTD Pic','data:image/png;base64,BB==');

select pg_temp.ok('anon cannot read finance_records', pg_temp.cnt('anon',null,'select 1 from finance_records') <= 0);
select pg_temp.ok('anon can read public landing_portfolios', pg_temp.cnt('anon',null,'select 1 from landing_portfolios') > 0);
select pg_temp.ok('anon cannot read app_users', pg_temp.cnt('anon',null,'select 1 from app_users') <= 0);
select pg_temp.ok('anon cannot read contact_inquiries', pg_temp.cnt('anon',null,'select 1 from contact_inquiries') <= 0);
select pg_temp.ok('unlisted auth user cannot read content_calendar', pg_temp.cnt('authenticated','stranger@nowhere.test','select 1 from content_calendar') = 0);
select pg_temp.ok('unlisted auth user cannot read clients', pg_temp.cnt('authenticated','stranger@nowhere.test','select 1 from clients') = 0);
select pg_temp.ok('unlisted auth user cannot read portal_records', pg_temp.cnt('authenticated','stranger@nowhere.test','select 1 from portal_records') = 0);
select pg_temp.ok('PIC cannot read finance_records', pg_temp.cnt('authenticated','pic1@test.id','select 1 from finance_records') = 0);
select pg_temp.ok('PIC cannot read shared_ext_snapshot', pg_temp.cnt('authenticated','pic1@test.id',$$select 1 from portal_records where id='shared_ext_snapshot'$$) = 0);
select pg_temp.ok('Client cannot read shared_ext_snapshot', pg_temp.cnt('authenticated','clienta@test.id',$$select 1 from portal_records where id='shared_ext_snapshot'$$) = 0);
select pg_temp.ok('Secretary can read shared_ext_snapshot', pg_temp.cnt('authenticated','sekretaris@upsociety.id',$$select 1 from portal_records where id='shared_ext_snapshot'$$) = 1);
select pg_temp.ok('Secretary can read finance_records', pg_temp.cnt('authenticated','sekretaris@upsociety.id','select 1 from finance_records') >= 1);
select pg_temp.ok('Director can read finance_records', pg_temp.cnt('authenticated','ariqoh@direktur.id','select 1 from finance_records') >= 1);
select pg_temp.ok('Client A sees own brand calendar', pg_temp.cnt('authenticated','clienta@test.id',$$select 1 from content_calendar where id='t-a'$$) = 1);
select pg_temp.ok('Client A cannot see Client B calendar', pg_temp.cnt('authenticated','clienta@test.id',$$select 1 from content_calendar where id='t-b'$$) = 0);
select pg_temp.ok('Multi-client user sees both BrandA and BrandB', pg_temp.cnt('authenticated','clientmulti@test.id',$$select 1 from content_calendar where id in ('t-a','t-b')$$) = 2);
select pg_temp.ok('Multi-client user cannot see unassigned BrandC', pg_temp.cnt('authenticated','clientmulti@test.id',$$select 1 from content_calendar where id='t-c'$$) = 0);
select pg_temp.ok('Unregistered authenticated user cannot read content_calendar', pg_temp.cnt('authenticated','stranger@evil.id','select 1 from content_calendar') = 0);
select pg_temp.ok('Unregistered authenticated user cannot read clients', pg_temp.cnt('authenticated','stranger@evil.id','select 1 from clients') = 0);
select pg_temp.ok('Unregistered authenticated user cannot read app_users', pg_temp.cnt('authenticated','stranger@evil.id','select 1 from app_users') = 0);
select pg_temp.ok('Client A sees own chat room & global', pg_temp.cnt('authenticated','clienta@test.id',$$select 1 from workspace_chats where id in ('ch-a','ch-g')$$) = 2);
select pg_temp.ok('Client A cannot see Client B chat room', pg_temp.cnt('authenticated','clienta@test.id',$$select 1 from workspace_chats where id='ch-b'$$) = 0);
select pg_temp.ok('Multi-client user sees both BrandA and BrandB chat rooms', pg_temp.cnt('authenticated','clientmulti@test.id',$$select 1 from workspace_chats where id in ('ch-a','ch-b','ch-g')$$) = 3);
select pg_temp.ok('PIC cannot read Director signature', pg_temp.cnt('authenticated','pic1@test.id',$$select 1 from user_signatures where id='sig-dir'$$) = 0);
select pg_temp.ok('PIC can read own signature', pg_temp.cnt('authenticated','pic1@test.id',$$select 1 from user_signatures where id='sig-pic'$$) = 1);
select pg_temp.ok('Director can read all signatures', pg_temp.cnt('authenticated','ariqoh@direktur.id','select 1 from user_signatures') >= 2);
select pg_temp.ok('Client cannot read finance_records', pg_temp.cnt('authenticated','clienta@test.id','select 1 from finance_records') = 0);
select pg_temp.ok('authenticated cannot read server_state', pg_temp.cnt('authenticated','ariqoh@direktur.id','select 1 from server_state') <= 0);
select pg_temp.ok('anon cannot read server_state', pg_temp.cnt('anon',null,'select 1 from server_state') <= 0);
select pg_temp.ok('service_role reads server_state', pg_temp.cnt('service_role',null,'select 1 from server_state') >= 1);

-- privilege escalation & last SUPER_ADMIN protection checks
do $$
declare escalated boolean := false;
begin
  perform set_config('request.jwt.claims','{"role":"authenticated","email":"pic1@test.id"}',true);
  set local role authenticated;
  begin
    update app_users set role = 'SUPER_ADMIN' where email = 'pic1@test.id';
    escalated := true;
  exception when others then
    escalated := false;
  end;
  reset role;
  if escalated then raise exception 'RLS CHECK FAILED: PIC escalated own role to SUPER_ADMIN'; end if;
  raise notice 'ok  - PIC cannot escalate own role to SUPER_ADMIN';
end $$;

do $$
declare deleted_last boolean := false;
begin
  begin
    delete from app_users where role = 'SUPER_ADMIN';
    deleted_last := true;
  exception when others then
    deleted_last := false;
  end;
  if deleted_last then raise exception 'CHECK FAILED: deleted last SUPER_ADMIN'; end if;
  raise notice 'ok  - last SUPER_ADMIN cannot be deleted';
end $$;

-- anon can submit the public contact form
do $$ begin
  perform set_config('request.jwt.claims','{"role":"anon"}',true); set local role anon;
  insert into contact_inquiries (name,email,message) values ('x','x@x.id','hi');
  reset role;
  raise notice 'ok  - anon can insert contact_inquiries';
end $$;

-- triggers
do $$
declare v1 int; v2 int; t1 timestamptz; t2 timestamptz;
begin
  select version, updated_at into v1, t1 from content_calendar where id='t-a';
  update content_calendar set title='A2', updated_at = timestamptz '2000-01-01' where id='t-a';
  select version, updated_at into v2, t2 from content_calendar where id='t-a';
  if v2 <> v1 + 1 then raise exception 'version trigger failed (% -> %)', v1, v2; end if;
  if t2 < now() - interval '1 minute' then raise exception 'updated_at trigger failed (client-supplied value was kept)'; end if;
  raise notice 'ok  - updated_at + version triggers fire';
end $$;

-- realtime publication membership
select pg_temp.ok('realtime publication includes content_calendar',
  exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='content_calendar'));
select pg_temp.ok('no portal_sessions table (device cap removed)', to_regclass('public.portal_sessions') is null);

-- multi-platform schema columns (migration 00013)
select pg_temp.ok('kol_details has platforms jsonb column',
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='kol_details' and column_name='platforms'));
select pg_temp.ok('client_incidents has platforms jsonb column',
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='client_incidents' and column_name='platforms'));
select pg_temp.ok('media_assets has platforms jsonb column',
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='media_assets' and column_name='platforms'));
rollback;
