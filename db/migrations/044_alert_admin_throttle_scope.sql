-- 044_alert_admin_throttle_scope.sql
-- ١) files_to_alert كانت متاحة لأي مستخدم وبترجّع file_id وstorage_path → للمدير بس.
-- ٢) bump_throttle لازم تفضل متاحة قبل الدخول (مسار نسيت كلمة السر)، بس ماينفعش
--    أي حد يستخدمها على نطاق غير نطاقات الاستعادة (كان ممكن يزوّم طلب استعادة لحد).
create or replace function files_to_alert() returns table (file_id uuid, storage_path text)
  language sql stable security definer set search_path = public, pg_temp
  as $$
    select f.file_id, f.storage_path
      from files_missing_blob() f
     where (is_admin() or is_privileged())
       and not exists (select 1 from file_alerts a where a.file_id = f.file_id)
  $$;

revoke all on function files_to_alert() from public;
grant execute on function files_to_alert() to app_user;

create or replace function bump_throttle(k text, lim integer, window_minutes integer)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $fn$
declare c integer;
begin
  -- النطاق الوحيد المسموح بلا جلسة هو الاستعادة. غيره: مفيش عدّ (false بهدوء).
  if not (is_privileged() or is_admin() or k like 'recovery:%' or k like 'proof:%') then
    return false;
  end if;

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

revoke all on function bump_throttle(text, integer, integer) from public;
grant execute on function bump_throttle(text, integer, integer) to app_user, app_auth;
