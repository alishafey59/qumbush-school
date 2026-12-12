-- 037_owner_flag_contact.sql
-- ١) is_privileged: «مفيش مستخدم» ما تعنيش «مالك». المالك بقى له علامة صريحة
--    (app.owner) بيحطها الكود في فرع asOwner بس. من غير كده أي استعلام بلا سياق
--    كان بياخد صلاحيات المالك — نفس شكل ثغرة file_blob.
-- ٢) contact_for: بديل profile_contact. العلاقة بتتقرر **جوّه الدالة**، واللي
--    مسموح بس هو اللي بيرجع. من غير علاقة: صفر صفوف، مش خطأ.
create or replace function is_privileged() returns boolean
  language sql stable
  as $$ select coalesce(current_setting('app.owner', true), '') = '1' $$;

create or replace function contact_for(p_id uuid)
returns table (role text, teacher_id uuid, student_id uuid, guardian_id uuid, is_active boolean, display_name text)
language sql stable security definer set search_path = public, pg_temp
as $$
  select p.role, t.id, s.id, g.id, p.is_active, p.full_name
    from profiles p
    left join teachers t on t.profile_id = p.id
    left join students s on s.profile_id = p.id
    left join guardians g on g.profile_id = p.id
   where p.id = p_id
     and (
       is_privileged()
       or p_id = current_profile_id()
       or is_admin()
       or p.role = 'admin'
       -- محادثة قائمة بين الاتنين
       or exists (
         select 1 from conversation_participants me
           join conversation_participants them on them.conversation_id = me.conversation_id
          where me.profile_id = current_profile_id() and them.profile_id = p_id
       )
       -- ولي أمر بيقرا ابنه، أو مدرس/إدارة بيكلّم ولي أمر طالب في فصله
       or (p.role = 'student' and is_guardian_of(s.id))
       or (p.role = 'student' and teaches_class((select e.class_id from enrollments e
             where e.student_id = s.id and e.status = 'active' limit 1)))
       or (p.role = 'teacher' and exists (
             select 1 from enrollments e
               join teacher_assignments ta on ta.teacher_id = t.id and ta.class_id = e.class_id
              where e.status = 'active' and e.student_id = current_student_id()))
       or (p.role = 'teacher' and exists (
             select 1 from guardian_students gs
               join enrollments e on e.student_id = gs.student_id and e.status = 'active'
               join teacher_assignments ta on ta.teacher_id = t.id and ta.class_id = e.class_id
              where gs.guardian_id = current_guardian_id()))
       or (p.role = 'guardian' and exists (
             select 1 from guardian_students gs
               join enrollments e on e.student_id = gs.student_id and e.status = 'active'
               join teacher_assignments ta on ta.teacher_id = current_teacher_id() and ta.class_id = e.class_id
              where gs.guardian_id = g.id))
     )
$$;

revoke all on function contact_for(uuid) from public;
grant execute on function contact_for(uuid) to app_user;
grant execute on function is_privileged() to app_user;
