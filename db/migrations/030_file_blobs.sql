-- 030_file_blobs.sql
-- ملفات المدرسة بتتنقل من القرص للداتابيز.
-- السبب: القرص على الاستضافة مؤقت، فأي نشر أو إعادة تشغيل بتمسح المذكرات والملازم.
-- مفيش خدمة جديدة ولا مفاتيح: نفس القاعدة اللي فيها كل حاجة.
--
-- الصلاحيات: الجدول RLS مفعّل **بلا سياسات مباشرة**. الباب الوحيد هو دالتين
-- SECURITY DEFINER: واحدة بتخزّن (للمدير والمدرس)، وواحدة بتقرأ (المسار نفسه
-- بيتأكد من صلاحية الملف قبل ما يناديها). كده مفيش طريق جانبي للقراية.

create table if not exists file_blobs (
  file_id uuid primary key references educational_files(id) on delete cascade,
  data bytea not null,
  byte_size integer not null check (byte_size > 0),
  sha256 text,
  created_at timestamptz not null default now()
);

alter table file_blobs enable row level security;

create or replace function store_file_blob(p_file uuid, p_data bytea, p_sha text default null) returns void
  language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not (is_admin() or current_role_name() = 'teacher') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into file_blobs (file_id, data, byte_size, sha256)
  values (p_file, p_data, length(p_data), p_sha)
  on conflict (file_id) do update
    set data = excluded.data, byte_size = excluded.byte_size, sha256 = excluded.sha256;
end $$;

create or replace function file_blob(p_file uuid) returns bytea
  language sql stable security definer set search_path = public, pg_temp
  as $$ select data from file_blobs where file_id = p_file $$;

create or replace function files_storage_used() returns bigint
  language sql stable security definer set search_path = public, pg_temp
  as $$ select coalesce(sum(byte_size), 0)::bigint from file_blobs $$;

-- كل الملفات اللي لسه من غير بايتات — للاستيراد مرة واحدة عند الإقلاع
create or replace function files_missing_blob() returns table (file_id uuid, storage_path text)
  language sql stable security definer set search_path = public, pg_temp
  as $$ select f.id, f.storage_path from educational_files f
          where not exists (select 1 from file_blobs b where b.file_id = f.id) $$;

grant execute on function store_file_blob(uuid, bytea, text) to app_user;
grant execute on function file_blob(uuid) to app_user;
grant execute on function files_storage_used() to app_user;
grant execute on function files_missing_blob() to app_user;
