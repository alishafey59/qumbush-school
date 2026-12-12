-- 024_student_message_target.sql
-- قراءة اسم الطالب وفصله ورقم ولي أمره تتم من مسار المدرس، وسياسة profiles
-- لا تسمح للمدرس بقراءة ملف الطالب، فالاستعلام كان يرجع صفر صفوف بصمت
-- (نفس نمط إشعار الغياب الأول). الحل: دالة SECURITY DEFINER واحدة.

create or replace function student_message_target(p_student_id uuid)
returns table (full_name text, class_name text, phone text, guardian_profile_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.full_name,
         c.name,
         coalesce(nullif(btrim(s.guardian_phone), ''), g.phone),
         g.profile_id
    from students s
    join profiles p on p.id = s.profile_id
    left join enrollments e on e.student_id = s.id and e.status = 'active'
    left join classes c on c.id = e.class_id
    left join lateral (
      select gu.phone, gu.profile_id
        from guardian_students gs
        join guardians gu on gu.id = gs.guardian_id
       where gs.student_id = s.id and gu.status = 'active'
       order by gs.verified_at
       limit 1
    ) g on true
   where s.id = p_student_id
$$;

revoke all on function student_message_target(uuid) from public;
grant execute on function student_message_target(uuid) to app_user, app_auth;
