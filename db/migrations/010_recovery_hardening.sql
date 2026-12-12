-- 010: تحصين الاستعادة — throttle بالنافذة الزمنية، دمج الطلبات، صلاحية، واحتفاظ

create table if not exists throttle_counters (
  key text primary key,
  window_start timestamptz not null default now(),
  count integer not null default 0
);
alter table throttle_counters enable row level security;
grant select, insert, update, delete on throttle_counters to app_auth, app_user;
drop policy if exists throttle_auth on throttle_counters;
create policy throttle_auth on throttle_counters for all to app_auth using (true) with check (true);
drop policy if exists throttle_admin on throttle_counters;
create policy throttle_admin on throttle_counters for all to app_user using (is_admin()) with check (is_admin());

-- يزيد العدّاد داخل نافذة زمنية ويرجّع true لو تجاوز الحد
create or replace function bump_throttle(k text, lim integer, window_minutes integer)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $fn$
declare c integer;
begin
  insert into throttle_counters (key, window_start, count) values (k, now(), 1)
  on conflict (key) do update set
    count = case when throttle_counters.window_start < now() - make_interval(mins => window_minutes)
                 then 1 else throttle_counters.count + 1 end,
    window_start = case when throttle_counters.window_start < now() - make_interval(mins => window_minutes)
                        then now() else throttle_counters.window_start end
  returning count into c;
  return c > lim;
end;
$fn$;

alter table recovery_requests add column if not exists attempt_count integer not null default 1;
alter table recovery_requests add column if not exists last_attempt_at timestamptz not null default now();
alter table recovery_requests add column if not exists expires_at timestamptz not null default now() + interval '7 days';

-- دمج المعلّق المكرر الموجود قبل فرض القيد
with ranked as (
  select id, row_number() over (partition by identifier_kind, identifier_value order by requested_at desc) as rn
    from recovery_requests where status = 'pending'
)
update recovery_requests rr set status = 'rejected', note = coalesce(rr.note, 'مكرر — دُمج في طلب أحدث')
  from ranked r where r.id = rr.id and r.rn > 1;

-- طلب معلّق واحد لكل بيان (الطلبات المكررة تُدمج في نفس الصف)
create unique index if not exists recovery_one_pending_uq
  on recovery_requests (identifier_kind, identifier_value) where status = 'pending';
create index if not exists recovery_expiry_idx on recovery_requests (expires_at);

-- سياسة احتفاظ: تُحذف الطلبات نهائيًا بعد ٣٠ يومًا (مع الـIP وuser-agent)
create or replace function purge_recovery() returns integer
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare n integer;
begin
  update recovery_requests set status = 'rejected', note = coalesce(note, 'انتهت صلاحية الطلب')
   where status = 'pending' and expires_at < now();
  delete from recovery_requests where requested_at < now() - interval '30 days';
  get diagnostics n = row_count;
  delete from throttle_counters where window_start < now() - interval '1 day';
  return n;
end;
$fn$;
