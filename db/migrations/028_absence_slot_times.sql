-- 028_absence_slot_times.sql
-- تلات ثقوب ظهرت وأنا بجرّب السيناريو بعيني (مش في الاختبارات، لأن الاختبارات بتقرأ كمدير):
--  1) وقت الحصة في التغطية كان بيتقرأ من جدول timetable_slots، والمدرس البديل مايشوفش
--     إلا حصصه هو — فالساعة كانت تطلع 00:00 والطالب بيشوف حصة بلا وقت.
--     الحل الصح أصلاً: التغطية بتسجّل وقتها وقت التوليد (الحصة تاريخ، مش عرض حي).
--  2) عدد طلاب الفصل كان بيتقرأ من enrollments، والبديل مش مدرس الفصل ده — فبيطلع صفر.
--  3) البديل كان مايقدرش يسجّل حضور الحصة اللي غطّاها، لأن سياسة الحضور بتشترط
--     teaches_class_subject. التغطية المعتمدة بقت تسمحله — وبس هي.

alter table lesson_coverages add column if not exists starts_at time;
alter table lesson_coverages add column if not exists ends_at time;

update lesson_coverages lc
   set starts_at = ts.starts_at, ends_at = ts.ends_at
  from timetable_slots ts
 where ts.id = lc.slot_id and lc.starts_at is null;

create or replace function generate_absence_coverages(p_absence_id uuid) returns integer
  language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  a teacher_absences%rowtype;
  n integer := 0;
begin
  select * into a from teacher_absences where id = p_absence_id;
  if not found then
    return 0;
  end if;
  if not (is_admin() or a.teacher_id = current_teacher_id()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  insert into lesson_coverages
    (absence_id, slot_id, lesson_date, period_no, class_id, subject_id, absent_teacher_id, starts_at, ends_at)
  select a.id, ts.id, a.absence_date, ts.period_no, ts.class_id, ts.subject_id, a.teacher_id, ts.starts_at, ts.ends_at
    from timetable_slots ts
   where ts.teacher_id = a.teacher_id
     and ts.day_of_week = extract(dow from a.absence_date)::int
     and (a.kind = 'full_day' or ts.period_no = a.period_no)
  on conflict (absence_id, slot_id) do nothing;

  get diagnostics n = row_count;
  return n;
end $$;

-- عدد الطلاب النشطين في فصل — للعرض، مش بيعدّل حاجة
create or replace function class_active_students(cid uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$ select count(*)::int from enrollments e join students s on s.id = e.student_id
          where e.class_id = cid and e.status = 'active' and s.status = 'active' $$;

-- هل المدرس ده بيغطي الحصة دي في اليوم ده؟ (تغطية معتمدة من المدير)
create or replace function covers_lesson(cid uuid, sid uuid, d date) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (
         select 1 from lesson_coverages lc
          where lc.substitute_teacher_id = current_teacher_id()
            and lc.class_id = cid and lc.subject_id = sid
            and lc.lesson_date = d and lc.status = 'assigned'
       ) $$;

grant execute on function class_active_students(uuid) to app_user;
grant execute on function covers_lesson(uuid, uuid, date) to app_user;

drop policy if exists attendance_teacher_write on attendance;
create policy attendance_teacher_write on attendance for insert to app_user with check (
  is_admin()
  or (current_role_name() = 'teacher' and teaches_class_subject(class_id, subject_id))
  or (current_role_name() = 'teacher' and covers_lesson(class_id, subject_id, attendance_date))
);

drop policy if exists attendance_teacher_update on attendance;
create policy attendance_teacher_update on attendance for update to app_user
  using (
    is_admin()
    or (current_role_name() = 'teacher' and teaches_class_subject(class_id, subject_id))
    or (current_role_name() = 'teacher' and covers_lesson(class_id, subject_id, attendance_date))
  )
  with check (
    is_admin()
    or (current_role_name() = 'teacher' and teaches_class_subject(class_id, subject_id))
    or (current_role_name() = 'teacher' and covers_lesson(class_id, subject_id, attendance_date))
  );

drop policy if exists attendance_select on attendance;
create policy attendance_select on attendance for select to app_user using (
  is_admin()
  or (current_role_name() = 'student' and student_id = current_student_id())
  or (current_role_name() = 'guardian' and is_guardian_of(student_id))
  or (current_role_name() = 'teacher' and teaches_class(class_id))
  or (current_role_name() = 'teacher' and covers_lesson(class_id, subject_id, attendance_date))
);
