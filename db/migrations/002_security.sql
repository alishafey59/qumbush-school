-- =============================================================
-- 002: الحد الأمني على مستوى قاعدة البيانات
-- دور app_user محدود + RLS مفعّل على كل جدول فيه بيانات خاصة.
-- التطبيق لا يعمل أبدًا بصلاحية مالك الجداول؛ كل استعلام يمر بدور محدود
-- ويحمل هوية المستخدم في app.profile_id.
-- =============================================================

do $do$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then
    create role app_user nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_auth') then
    create role app_auth nologin;
  end if;
end
$do$;

-- ---------- دوال مساعدة (SECURITY DEFINER لأنها تحتاج قراءة profiles بدون تكرار السياسات) ----------
create or replace function current_profile_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.profile_id', true), '')::uuid $$;

create or replace function current_role_name() returns text
  language sql stable security definer set search_path = public, pg_temp
  as $$ select role from profiles where id = current_profile_id() $$;

create or replace function current_teacher_id() returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select id from teachers where profile_id = current_profile_id() $$;

create or replace function current_student_id() returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select id from students where profile_id = current_profile_id() $$;

create or replace function current_guardian_id() returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select id from guardians where profile_id = current_profile_id() $$;

create or replace function is_admin() returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select coalesce((select role = 'admin' from profiles where id = current_profile_id()), false) $$;

create or replace function my_class_id() returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select class_id from enrollments where student_id = current_student_id() and status = 'active' limit 1 $$;

create or replace function teaches_class(cid uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (select 1 from teacher_assignments where teacher_id = current_teacher_id() and class_id = cid) $$;

create or replace function teaches_class_subject(cid uuid, sid uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (select 1 from teacher_assignments where teacher_id = current_teacher_id() and class_id = cid and subject_id = sid) $$;

create or replace function is_guardian_of(sid uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (select 1 from guardian_students where guardian_id = current_guardian_id() and student_id = sid) $$;

-- ---------- الصلاحيات ----------
grant usage on schema public to app_user, app_auth;
grant select, insert, update, delete on all tables in schema public to app_user;
grant usage, select on all sequences in schema public to app_user;

-- دور تسجيل الدخول: أقل ما يكفي للتحقق من الهوية وإنشاء الجلسة فقط
grant select on profiles, students, student_codes, teachers, guardians to app_auth;
grant update (failed_attempts, locked_until, last_used_at) on student_codes to app_auth;
grant select, insert, update on sessions to app_auth;
grant select, insert, update, delete on login_attempts to app_auth;
grant insert on audit_logs to app_auth;
grant usage, select on all sequences in schema public to app_auth;

-- ---------- تفعيل RLS ----------
alter table profiles               enable row level security;
alter table sessions               enable row level security;
alter table teachers               enable row level security;
alter table students               enable row level security;
alter table student_codes          enable row level security;
alter table enrollments            enable row level security;
alter table classes                enable row level security;
alter table subjects               enable row level security;
alter table teacher_assignments    enable row level security;
alter table guardians              enable row level security;
alter table guardian_students      enable row level security;
alter table academic_years         enable row level security;
alter table terms                  enable row level security;
alter table exams                  enable row level security;
alter table grades                 enable row level security;
alter table grade_change_requests  enable row level security;
alter table attendance             enable row level security;
alter table assignments            enable row level security;
alter table educational_files      enable row level security;
alter table announcements          enable row level security;
alter table timetable_slots        enable row level security;
alter table conversations          enable row level security;
alter table conversation_participants enable row level security;
alter table messages               enable row level security;
alter table notifications          enable row level security;
alter table audit_logs             enable row level security;
alter table settings               enable row level security;

-- ---------- سياسات نطاق تسجيل الدخول (app_auth) ----------
drop policy if exists profiles_auth_read on profiles;
create policy profiles_auth_read on profiles for select to app_auth using (true);
drop policy if exists students_auth_read on students;
create policy students_auth_read on students for select to app_auth using (true);
drop policy if exists student_codes_auth_read on student_codes;
create policy student_codes_auth_read on student_codes for select to app_auth using (true);
drop policy if exists student_codes_auth_update on student_codes;
create policy student_codes_auth_update on student_codes for update to app_auth using (true) with check (true);
drop policy if exists teachers_auth_read on teachers;
create policy teachers_auth_read on teachers for select to app_auth using (true);
drop policy if exists guardians_auth_read on guardians;
create policy guardians_auth_read on guardians for select to app_auth using (true);
drop policy if exists sessions_auth_all on sessions;
create policy sessions_auth_all on sessions for all to app_auth using (true) with check (true);
drop policy if exists audit_auth_insert on audit_logs;
create policy audit_auth_insert on audit_logs for insert to app_auth with check (true);

-- ---------- profiles ----------
drop policy if exists profiles_select on profiles;
create policy profiles_select on profiles for select to app_user using (
  id = current_profile_id()
  or is_admin()
  or (current_role_name() = 'teacher' and (
        exists (select 1 from teachers t where t.profile_id = profiles.id)
        or exists (select 1 from students s join enrollments e on e.student_id = s.id
                    where s.profile_id = profiles.id and e.status = 'active' and teaches_class(e.class_id))))
  or (current_role_name() = 'guardian' and exists (
        select 1 from students s where s.profile_id = profiles.id and is_guardian_of(s.id)))
  or (current_role_name() = 'student' and exists (select 1 from teachers t where t.profile_id = profiles.id))
);
drop policy if exists profiles_update on profiles;
create policy profiles_update on profiles for update to app_user
  using (id = current_profile_id() or is_admin())
  with check (id = current_profile_id() or is_admin());
drop policy if exists profiles_insert on profiles;
create policy profiles_insert on profiles for insert to app_user with check (is_admin());

-- ---------- sessions ----------
drop policy if exists sessions_self on sessions;
create policy sessions_self on sessions for update to app_user
  using (profile_id = current_profile_id()) with check (profile_id = current_profile_id());

-- ---------- teachers ----------
drop policy if exists teachers_read on teachers;
create policy teachers_read on teachers for select to app_user using (true);
drop policy if exists teachers_admin on teachers;
create policy teachers_admin on teachers for all to app_user using (is_admin()) with check (is_admin());

-- ---------- students ----------
drop policy if exists students_select on students;
create policy students_select on students for select to app_user using (
  profile_id = current_profile_id()
  or is_admin()
  or (current_role_name() = 'teacher' and exists (
        select 1 from enrollments e where e.student_id = students.id and e.status = 'active' and teaches_class(e.class_id)))
  or (current_role_name() = 'guardian' and is_guardian_of(students.id))
);
drop policy if exists students_admin on students;
create policy students_admin on students for all to app_user using (is_admin()) with check (is_admin());

-- ---------- student_codes (إدارة فقط) ----------
drop policy if exists student_codes_admin on student_codes;
create policy student_codes_admin on student_codes for all to app_user using (is_admin()) with check (is_admin());

-- ---------- enrollments ----------
drop policy if exists enrollments_select on enrollments;
create policy enrollments_select on enrollments for select to app_user using (
  is_admin()
  or (current_role_name() = 'teacher' and teaches_class(class_id))
  or (current_role_name() = 'student' and student_id = current_student_id())
  or (current_role_name() = 'guardian' and is_guardian_of(student_id))
);
drop policy if exists enrollments_admin on enrollments;
create policy enrollments_admin on enrollments for all to app_user using (is_admin()) with check (is_admin());

-- ---------- جداول مرجعية ----------
drop policy if exists classes_read on classes;
create policy classes_read on classes for select to app_user using (true);
drop policy if exists classes_admin on classes;
create policy classes_admin on classes for all to app_user using (is_admin()) with check (is_admin());

drop policy if exists subjects_read on subjects;
create policy subjects_read on subjects for select to app_user using (true);
drop policy if exists subjects_admin on subjects;
create policy subjects_admin on subjects for all to app_user using (is_admin()) with check (is_admin());

drop policy if exists years_read on academic_years;
create policy years_read on academic_years for select to app_user using (true);
drop policy if exists years_admin on academic_years;
create policy years_admin on academic_years for all to app_user using (is_admin()) with check (is_admin());

drop policy if exists terms_read on terms;
create policy terms_read on terms for select to app_user using (true);
drop policy if exists terms_admin on terms;
create policy terms_admin on terms for all to app_user using (is_admin()) with check (is_admin());

drop policy if exists ta_read on teacher_assignments;
create policy ta_read on teacher_assignments for select to app_user using (true);
drop policy if exists ta_admin on teacher_assignments;
create policy ta_admin on teacher_assignments for all to app_user using (is_admin()) with check (is_admin());

-- ---------- guardians ----------
drop policy if exists guardians_select on guardians;
create policy guardians_select on guardians for select to app_user using (is_admin() or profile_id = current_profile_id());
drop policy if exists guardians_admin on guardians;
create policy guardians_admin on guardians for all to app_user using (is_admin()) with check (is_admin());

drop policy if exists gs_select on guardian_students;
create policy gs_select on guardian_students for select to app_user using (is_admin() or is_guardian_of(student_id));
drop policy if exists gs_admin on guardian_students;
create policy gs_admin on guardian_students for all to app_user using (is_admin()) with check (is_admin());

-- ---------- exams ----------
drop policy if exists exams_select on exams;
create policy exams_select on exams for select to app_user using (
  is_admin()
  or (current_role_name() = 'teacher' and (teacher_id = current_teacher_id() or teaches_class_subject(class_id, subject_id)))
  or (current_role_name() = 'student' and class_id = my_class_id())
  or (current_role_name() = 'guardian' and exists (
        select 1 from enrollments e where e.class_id = exams.class_id and is_guardian_of(e.student_id)))
);
drop policy if exists exams_admin on exams;
create policy exams_admin on exams for all to app_user using (is_admin()) with check (is_admin());

-- ---------- grades ----------
drop policy if exists grades_select on grades;
create policy grades_select on grades for select to app_user using (
  is_admin()
  or (current_role_name() = 'student' and student_id = current_student_id() and status = 'published')
  or (current_role_name() = 'guardian' and status = 'published' and is_guardian_of(student_id))
  or (current_role_name() = 'teacher' and exists (
        select 1 from exams e where e.id = grades.exam_id
          and (e.teacher_id = current_teacher_id() or teaches_class_subject(e.class_id, e.subject_id))))
);
drop policy if exists grades_teacher_insert on grades;
create policy grades_teacher_insert on grades for insert to app_user with check (
  is_admin() or (current_role_name() = 'teacher' and exists (
    select 1 from exams e where e.id = grades.exam_id
      and (e.teacher_id = current_teacher_id() or teaches_class_subject(e.class_id, e.subject_id))))
);
drop policy if exists grades_teacher_update on grades;
create policy grades_teacher_update on grades for update to app_user
  using (
    is_admin() or (current_role_name() = 'teacher' and status in ('draft','returned') and exists (
      select 1 from exams e where e.id = grades.exam_id
        and (e.teacher_id = current_teacher_id() or teaches_class_subject(e.class_id, e.subject_id))))
  )
  with check (
    is_admin() or (current_role_name() = 'teacher' and status in ('draft','submitted','returned') and exists (
      select 1 from exams e where e.id = grades.exam_id
        and (e.teacher_id = current_teacher_id() or teaches_class_subject(e.class_id, e.subject_id))))
  );

drop policy if exists gcr_select on grade_change_requests;
create policy gcr_select on grade_change_requests for select to app_user using (
  is_admin() or requested_by = current_profile_id()
);
drop policy if exists gcr_insert on grade_change_requests;
create policy gcr_insert on grade_change_requests for insert to app_user
  with check (requested_by = current_profile_id() and current_role_name() = 'teacher');

-- ---------- attendance ----------
drop policy if exists attendance_select on attendance;
create policy attendance_select on attendance for select to app_user using (
  is_admin()
  or (current_role_name() = 'student' and student_id = current_student_id())
  or (current_role_name() = 'guardian' and is_guardian_of(student_id))
  or (current_role_name() = 'teacher' and teaches_class(class_id))
);
drop policy if exists attendance_teacher_write on attendance;
create policy attendance_teacher_write on attendance for insert to app_user with check (
  is_admin() or (current_role_name() = 'teacher' and teaches_class_subject(class_id, subject_id))
);
drop policy if exists attendance_teacher_update on attendance;
create policy attendance_teacher_update on attendance for update to app_user
  using (is_admin() or (current_role_name() = 'teacher' and teaches_class_subject(class_id, subject_id)))
  with check (is_admin() or (current_role_name() = 'teacher' and teaches_class_subject(class_id, subject_id)));

-- ---------- assignments ----------
drop policy if exists assignments_select on assignments;
create policy assignments_select on assignments for select to app_user using (
  is_admin()
  or (current_role_name() = 'teacher' and teaches_class(class_id))
  or (current_role_name() = 'student' and class_id = my_class_id())
  or (current_role_name() = 'guardian' and exists (
        select 1 from enrollments e where e.class_id = assignments.class_id and is_guardian_of(e.student_id)))
);
drop policy if exists assignments_admin on assignments;
create policy assignments_admin on assignments for all to app_user using (is_admin()) with check (is_admin());
drop policy if exists assignments_teacher on assignments;
create policy assignments_teacher on assignments for all to app_user
  using (current_role_name() = 'teacher' and teaches_class(class_id))
  with check (current_role_name() = 'teacher' and teaches_class(class_id));

-- ---------- الملفات ----------
drop policy if exists files_select on educational_files;
create policy files_select on educational_files for select to app_user using (
  is_admin()
  or (visibility = 'staff' and current_role_name() = 'teacher')
  or (current_role_name() = 'teacher' and class_id is not null and teaches_class(class_id))
  or (current_role_name() = 'student' and (visibility = 'school' or class_id = my_class_id()))
  or (current_role_name() = 'guardian' and (visibility = 'school' or exists (
        select 1 from enrollments e where e.class_id = educational_files.class_id and is_guardian_of(e.student_id))))
);
drop policy if exists files_write on educational_files;
create policy files_write on educational_files for insert to app_user
  with check (is_admin() or current_role_name() = 'teacher');

-- ---------- الإعلانات ----------
drop policy if exists announcements_select on announcements;
create policy announcements_select on announcements for select to app_user using (
  is_admin()
  or (publish_at <= now() and (expires_at is null or expires_at > now()) and (
        audience = 'school'
        or (audience = 'role' and target_role = current_role_name())
        or (audience = 'class' and (
              class_id = my_class_id()
              or (current_role_name() = 'teacher' and teaches_class(class_id))
              or (current_role_name() = 'guardian' and exists (
                    select 1 from enrollments e where e.class_id = announcements.class_id and is_guardian_of(e.student_id)))))
        or (audience = 'subject' and current_role_name() = 'teacher' and exists (
              select 1 from teacher_assignments ta where ta.subject_id = announcements.subject_id and ta.teacher_id = current_teacher_id()))
      ))
);
drop policy if exists announcements_admin on announcements;
create policy announcements_admin on announcements for all to app_user using (is_admin()) with check (is_admin());
drop policy if exists announcements_teacher on announcements;
create policy announcements_teacher on announcements for all to app_user
  using (current_role_name() = 'teacher' and (
          (class_id is not null and teaches_class(class_id))
          or (subject_id is not null and exists (select 1 from teacher_assignments ta where ta.subject_id = announcements.subject_id and ta.teacher_id = current_teacher_id()))))
  with check (current_role_name() = 'teacher' and (
          (class_id is not null and teaches_class(class_id))
          or (subject_id is not null and exists (select 1 from teacher_assignments ta where ta.subject_id = announcements.subject_id and ta.teacher_id = current_teacher_id()))));

-- ---------- الجدول ----------
drop policy if exists timetable_select on timetable_slots;
create policy timetable_select on timetable_slots for select to app_user using (
  is_admin()
  or (current_role_name() = 'teacher' and (teacher_id = current_teacher_id() or teaches_class(class_id)))
  or (current_role_name() = 'student' and class_id = my_class_id())
  or (current_role_name() = 'guardian' and exists (
        select 1 from enrollments e where e.class_id = timetable_slots.class_id and is_guardian_of(e.student_id)))
);
drop policy if exists timetable_admin on timetable_slots;
create policy timetable_admin on timetable_slots for all to app_user using (is_admin()) with check (is_admin());

-- ---------- الرسائل ----------
drop policy if exists conv_select on conversations;
create policy conv_select on conversations for select to app_user using (
  is_admin() or exists (select 1 from conversation_participants cp where cp.conversation_id = conversations.id and cp.profile_id = current_profile_id())
);
drop policy if exists conv_insert on conversations;
create policy conv_insert on conversations for insert to app_user with check (created_by = current_profile_id());

drop policy if exists cp_select on conversation_participants;
create policy cp_select on conversation_participants for select to app_user using (
  is_admin() or profile_id = current_profile_id()
  or exists (select 1 from conversation_participants me where me.conversation_id = conversation_participants.conversation_id and me.profile_id = current_profile_id())
);
drop policy if exists cp_insert on conversation_participants;
create policy cp_insert on conversation_participants for insert to app_user with check (
  exists (select 1 from conversations c where c.id = conversation_participants.conversation_id and c.created_by = current_profile_id())
  or is_admin()
);

drop policy if exists messages_select on messages;
create policy messages_select on messages for select to app_user using (
  is_admin() or exists (select 1 from conversation_participants cp where cp.conversation_id = messages.conversation_id and cp.profile_id = current_profile_id())
);
drop policy if exists messages_insert on messages;
create policy messages_insert on messages for insert to app_user with check (
  sender_id = current_profile_id()
  and exists (select 1 from conversation_participants cp where cp.conversation_id = messages.conversation_id and cp.profile_id = current_profile_id())
);

-- ---------- الإشعارات ----------
drop policy if exists notifications_self on notifications;
create policy notifications_self on notifications for select to app_user using (profile_id = current_profile_id());
drop policy if exists notifications_update on notifications;
create policy notifications_update on notifications for update to app_user
  using (profile_id = current_profile_id()) with check (profile_id = current_profile_id());
drop policy if exists notifications_insert on notifications;
create policy notifications_insert on notifications for insert to app_user with check (current_profile_id() is not null);

-- ---------- سجل العمليات ----------
drop policy if exists audit_admin_read on audit_logs;
create policy audit_admin_read on audit_logs for select to app_user using (is_admin());
drop policy if exists audit_insert on audit_logs;
create policy audit_insert on audit_logs for insert to app_user with check (current_profile_id() is not null);

-- ---------- الإعدادات ----------
drop policy if exists settings_read on settings;
create policy settings_read on settings for select to app_user using (true);
drop policy if exists settings_write on settings;
create policy settings_write on settings for all to app_user using (is_admin()) with check (is_admin());
