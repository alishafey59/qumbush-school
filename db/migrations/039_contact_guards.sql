-- 039_contact_guards.sql
-- **أرقام تليفونات أهالي مكشوفة من غير جلسة**:
--   student_guardian_contacts([طالب]) → رقم ولي الأمر واسمه
--   student_message_target(طالب)      → الاسم ورقم التليفون
--   resolve_recovery_target('phone',…) → معرّف البروفايل
-- الاتنين الأولانيين كانوا ممنوحين لـapp_auth كمان (يعني «من غير جلسة»).
-- نفس نمط guardians_of_students: الحد جوّه الدالة، ومن غير حق = صفر صفوف.
-- والتالتة مش مستخدمة في الكود أصلًا — بتتشال.

create or replace function student_guardian_contacts(student_ids uuid[])
returns table (student_id uuid, phone text, guardian_name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.id,
         coalesce(nullif(btrim(s.guardian_phone), ''), c.phone),
         c.guardian_name
    from students s
    left join lateral (
      select gu.phone, p.full_name as guardian_name
        from guardian_students gs
        join guardians gu on gu.id = gs.guardian_id
        join profiles p on p.id = gu.profile_id
       where gs.student_id = s.id and gu.status = 'active'
       order by gs.verified_at
       limit 1
    ) c on true
   where s.id = any(student_ids)
     and (
       is_privileged() or is_admin()
       or is_guardian_of(s.id)
       or exists (
         select 1 from enrollments e
           join teacher_assignments ta on ta.class_id = e.class_id
          where e.student_id = s.id and e.status = 'active'
            and ta.teacher_id = current_teacher_id()
       )
     )
$$;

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
        from guardian_students gs join guardians gu on gu.id = gs.guardian_id
       where gs.student_id = s.id and gu.status = 'active'
       order by gs.verified_at limit 1
    ) g on true
   where s.id = p_student_id
     and (
       is_privileged() or is_admin()
       or is_guardian_of(s.id)
       or exists (
         select 1 from enrollments e2
           join teacher_assignments ta on ta.class_id = e2.class_id
          where e2.student_id = s.id and e2.status = 'active'
            and ta.teacher_id = current_teacher_id()
       )
     )
$$;

-- التلاتة: مفيش ترخيص عام، ومفيش app_auth
revoke all on function student_guardian_contacts(uuid[]) from public;
revoke all on function student_guardian_contacts(uuid[]) from app_auth;
revoke all on function student_message_target(uuid) from public;
revoke all on function student_message_target(uuid) from app_auth;
grant execute on function student_guardian_contacts(uuid[]) to app_user;
grant execute on function student_message_target(uuid) to app_user;

revoke all on function resolve_recovery_target(text, text) from public;
revoke all on function resolve_recovery_target(text, text) from app_auth;
revoke all on function resolve_recovery_target(text, text) from app_user;
drop function if exists resolve_recovery_target(text, text);
