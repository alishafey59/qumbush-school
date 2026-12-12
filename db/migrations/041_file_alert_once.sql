-- 041_file_alert_once.sql
-- إشعار «ملف محتواه ناقص» كان بيتكرر كل إقلاع لنفس الملف. بقى مرة واحدة لكل ملف.
create table if not exists file_alerts (
  file_id uuid primary key references educational_files(id) on delete cascade,
  notified_at timestamptz not null default now()
);

alter table file_alerts enable row level security;

drop policy if exists file_alerts_select on file_alerts;
create policy file_alerts_select on file_alerts for select to app_user using (is_admin());
drop policy if exists file_alerts_write on file_alerts;
create policy file_alerts_write on file_alerts for insert to app_user with check (is_admin());

grant select, insert on file_alerts to app_user;

-- الملفات المكسورة اللي لسه ما اتبلّغش عنها
create or replace function files_to_alert() returns table (file_id uuid, storage_path text)
  language sql stable security definer set search_path = public, pg_temp
  as $$ select f.file_id, f.storage_path
          from files_missing_blob() f
         where not exists (select 1 from file_alerts a where a.file_id = f.file_id) $$;

revoke all on function files_to_alert() from public;
grant execute on function files_to_alert() to app_user;
