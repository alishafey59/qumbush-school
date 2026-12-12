-- 040_files_select_uploader.sql
-- رفع ملف على مستوى المدرسة (بلا فصل) كان بيرجّع ٥٠٠: `insert ... returning` بيطبّق
-- سياسة القراءة، وسياسة القراءة للمدرس بتشترط فصلاً. الصف اللي بيرجع بيقع على القراءة.
-- الحل الصح: صاحب الملف يشوف ملفه دايمًا (ومدرسته زي ما هي).
drop policy if exists files_select on educational_files;
create policy files_select on educational_files for select to app_user using (
  is_admin()
  or uploaded_by = current_profile_id()
  or (visibility = 'staff' and current_role_name() = 'teacher')
  or (current_role_name() = 'teacher' and class_id is not null and teaches_class(class_id))
  or (current_role_name() = 'student' and (visibility = 'school' or class_id = my_class_id()))
  or (current_role_name() = 'guardian' and (visibility = 'school' or exists (
        select 1 from enrollments e where e.class_id = educational_files.class_id and is_guardian_of(e.student_id))))
);
