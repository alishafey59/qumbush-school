-- 034_guardians_guard.sql
-- `guardians_of_students(uuid[])` كانت SECURITY DEFINER بلا فحص: أي مستخدم داخل
-- يبعت معرّفات أي طلاب وياخد معرّفات حسابات أولياء أمورهم (خريطة علاقات).
-- الفحص: مدير، أو مدرس للفصل، أو ولي أمر للطالب نفسه، أو سياق مالك (نسخ/إشعارات).
create or replace function guardians_of_students(student_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct g.profile_id
    from guardian_students gs
    join guardians g on g.id = gs.guardian_id
   where gs.student_id = any(student_ids)
     and (
       is_privileged()
       or is_admin()
       or is_guardian_of(gs.student_id)
       or exists (
         select 1 from enrollments e
           join teacher_assignments ta on ta.class_id = e.class_id
          where e.student_id = gs.student_id and e.status = 'active'
            and ta.teacher_id = current_teacher_id()
       )
     )
$$;

revoke all on function guardians_of_students(uuid[]) from public;
grant execute on function guardians_of_students(uuid[]) to app_user;
