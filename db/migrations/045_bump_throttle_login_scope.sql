-- ٠٤٤ حصرت bump_throttle في نطاقات الاستعادة، وده كسر قفل الدخول نفسه:
-- المفتاح اللي auth.ts بيستخدمه `login:ip:...` بقى يرجع false بهدوء، فالقفل
-- ما اشتغلش خالص (٨ فحوص وقعت). النطاقات المسموحة بلا جلسة هي التلاتة اللي
-- الكود فعلًا بيستخدمها، وبشكلها بالظبط — أي مفتاح تاني بيترجع false بهدوء.
create or replace function bump_throttle(k text, lim integer, window_minutes integer)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $fn$
declare c integer;
begin
  if not (
       is_privileged() or is_admin()
       or k ~ '^recovery:(id|ip):'
       or k ~ '^login:ip:'
       or k ~ '^proof:'
     ) then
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
