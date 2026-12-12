-- 021_daily_attendance.sql
-- دفتر الحضور اليومي: غياب الطالب في اليوم كله، منفصل عن حضور الحصة بالمادة.
-- الغياب في المدارس المصرية يُحسب بالأيام، وده الدفتر اللي بيتسلّم للإدارة.
-- (018 و019 محجوزان للناشر.)

create table if not exists daily_attendance (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references classes(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  attendance_date date not null,
  status text not null check (status in ('present','absent','late','excused')),
  note text,
  recorded_by uuid not null references profiles(id),
  recorded_at timestamptz not null default now(),
  updated_by uuid references profiles(id),
  updated_at timestamptz,
  unique (student_id, attendance_date)
);

create index if not exists daily_attendance_class_date_idx on daily_attendance (class_id, attendance_date);

alter table daily_attendance enable row level security;

drop policy if exists daily_select on daily_attendance;
create policy daily_select on daily_attendance for select to app_user using (
  is_admin()
  or (current_role_name() = 'teacher' and teaches_class(class_id))
  or (current_role_name() = 'student' and student_id = current_student_id())
  or (current_role_name() = 'guardian' and is_guardian_of(student_id))
);

drop policy if exists daily_write on daily_attendance;
create policy daily_write on daily_attendance for insert to app_user with check (
  is_admin() or (current_role_name() = 'teacher' and teaches_class(class_id))
);

drop policy if exists daily_update on daily_attendance;
create policy daily_update on daily_attendance for update to app_user
  using (is_admin() or (current_role_name() = 'teacher' and teaches_class(class_id)))
  with check (is_admin() or (current_role_name() = 'teacher' and teaches_class(class_id)));

grant select, insert, update on daily_attendance to app_user;
