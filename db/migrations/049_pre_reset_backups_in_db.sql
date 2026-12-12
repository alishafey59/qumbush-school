-- النسخة اللي بتتاخد قبل «ابدأ من الصفر» كانت بتتحفظ على القرص (STORAGE_DIR)،
-- وعلى Render المسار ده مؤقت: أول نشر بيمسحه، والمدير يكون ماسح بياناته وماسك
-- لينك ميّت. فالتخزين بقى في الداتابيز، زي بايتات الملفات.
create table if not exists pre_reset_backups (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  byte_size bigint not null,
  sha256 text,
  data bytea not null
);
alter table pre_reset_backups enable row level security;
-- مفيش أي سياسة: مفيش وصول مباشر للجدول من أي دور تطبيقي. الوصول كله عبر
-- الدوال اللي تحت، وكلها بتتأكد إن اللي بينادي مدير.

-- حفظ نسخة، والاحتفاظ بأحدث ٣ بس (الأقدم بيتشال)
create or replace function pre_reset_store(p_data bytea, p_sha text default null) returns uuid
  language plpgsql security definer set search_path = public, pg_temp as $$
declare new_id uuid;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into pre_reset_backups (byte_size, sha256, data)
  values (length(p_data), p_sha, p_data) returning id into new_id;
  delete from pre_reset_backups
   where id not in (select id from pre_reset_backups order by created_at desc limit 3);
  return new_id;
end $$;

create or replace function pre_reset_list() returns table (id uuid, created_at timestamptz, byte_size bigint, sha256 text)
  language sql stable security definer set search_path = public, pg_temp as $$
    select b.id, b.created_at, b.byte_size, b.sha256
      from pre_reset_backups b
     where is_admin()
     order by b.created_at desc
  $$;

create or replace function pre_reset_fetch(p_id uuid) returns bytea
  language sql stable security definer set search_path = public, pg_temp as $$
    select b.data from pre_reset_backups b where b.id = p_id and is_admin()
  $$;

-- دليل «البيانات تجريبية» من غير الاعتماد على ملف على القرص (مش موجود على Postgres)
create or replace function demo_data_evidence() returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare marker boolean; forced int; demo_names int;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  select exists (select 1 from settings where key = 'demo_seeded') into marker;
  select count(*)::int into forced from profiles where must_change_password and role <> 'admin';
  select count(*)::int into demo_names from students where full_name like '%تجربة%';
  return jsonb_build_object('marker', marker, 'forcedPasswordChange', forced, 'demoNames', demo_names,
                            'detected', marker or forced > 0 or demo_names > 0);
end $$;

revoke all on function pre_reset_store(bytea, text) from public;
revoke all on function pre_reset_list() from public;
revoke all on function pre_reset_fetch(uuid) from public;
revoke all on function demo_data_evidence() from public;
grant execute on function pre_reset_store(bytea, text) to app_user, app_auth;
grant execute on function pre_reset_list() to app_user, app_auth;
grant execute on function pre_reset_fetch(uuid) to app_user, app_auth;
grant execute on function demo_data_evidence() to app_user, app_auth;

-- **مهم**: جدول النسخ لازم يفضل بعد المسح، وإلا النسخة تمسح نفسها
create or replace function reset_keep_tables() returns text[]
  language sql immutable as $$
    select array['profiles','settings','audit_logs','schema_migrations',
                 'throttle_counters','login_attempts','academic_years','terms','sessions',
                 'pre_reset_backups']
  $$;
revoke all on function reset_keep_tables() from public;
