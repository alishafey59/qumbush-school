-- 014: رقم ولي الأمر بيان في ملف الطالب، وليس وسيلة دخول
-- الاستعادة بالرقم تخص أولياء الأمور والمدرسين فقط؛ الطالب يستعيد بالكود.
create or replace function resolve_recovery_target(kind text, value text)
returns uuid language sql stable security definer set search_path = public, pg_temp
as $$
  select case
    when kind = 'code' then (
      select s.profile_id from student_codes sc
        join students s on s.id = sc.student_id
       where sc.is_active and upper(sc.code) = upper(btrim(value)) limit 1)
    when kind = 'phone' then (
      select p.id from profiles p
       where p.is_active
         and p.role <> 'student'
         and regexp_replace(coalesce(p.phone,''), '[^0-9]', '', 'g') = regexp_replace(value, '[^0-9]', '', 'g')
         and regexp_replace(value, '[^0-9]', '', 'g') <> ''
       limit 1)
  end
$$;

-- أرقام الطلاب الشخصية لا تُستخدم للدخول
update profiles set phone = null where role = 'student';
