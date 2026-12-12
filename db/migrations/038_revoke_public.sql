-- 038_revoke_public.sql
-- في Postgres **كل دالة بتترخّص لـPUBLIC افتراضيًا**. يعني `grant execute to app_user`
-- مش بيقفل حاجة: الباب كان مفتوح لـPUBLIC (ومنهم app_auth = «من غير جلسة»).
-- `profile_contact` فضلت مقفولة-نص-مقفولة بعد 037، والمراجع دخلها من غير جلسة.
--
-- الترحيل ده بيعمل حاجتين:
--  ١) `profile_contact` تتشال خالص — مسار الاستعادة بقى على `contact_for`.
--  ٢) كل دالة بتاخد معرّف/بتلمس بيانات: revoke من PUBLIC، وبعدها grant صريح
--     للدور اللي محتاجها بس.

-- ١) الدالة القديمة
revoke all on function profile_contact(uuid) from public;
revoke all on function profile_contact(uuid) from app_user;
revoke all on function profile_contact(uuid) from app_auth;
drop function if exists profile_contact(uuid);

-- ٢) سحب الترخيص العام من كل الدوال
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
  loop
    execute format('revoke all on function %s from public', f.sig);
  end loop;
end $$;

-- ٣) منح صريح: دور التطبيق (المستخدم المسجّل)
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
  loop
    execute format('grant execute on function %s to app_user', f.sig);
  end loop;
end $$;

-- ٤) مسار «نسيت كلمة السر» بيشتغل قبل الدخول (دور app_auth) — تلات دوال بس
grant execute on function bump_throttle(text, integer, integer) to app_auth;
grant execute on function resolve_recovery_target(text, text) to app_auth;
grant execute on function submit_recovery_request(text, text, text, text, integer) to app_auth;
grant execute on function student_guardian_contacts(uuid[]) to app_auth;
