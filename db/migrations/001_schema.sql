-- =============================================================
-- نظام إدارة مدرسة قمبش الثانوية المشتركة
-- 001: المخطط الأساسي (PostgreSQL 14+ / Supabase)
-- =============================================================

create table if not exists schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);

-- دالة تحديث وقت التعديل
create or replace function set_updated_at() returns trigger as $fn$
begin
  new.updated_at = now();
  return new;
end;
$fn$ language plpgsql;

-- ---------- الأعوام والفصول الدراسية ----------
create table academic_years (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  starts_on date not null,
  ends_on date not null,
  is_current boolean not null default false,
  created_at timestamptz not null default now(),
  constraint academic_years_dates_ck check (ends_on > starts_on)
);
create unique index academic_years_one_current_uq on academic_years (is_current) where is_current;

create table terms (
  id uuid primary key default gen_random_uuid(),
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  name text not null,
  starts_on date not null,
  ends_on date not null,
  is_current boolean not null default false,
  unique (academic_year_id, name),
  constraint terms_dates_ck check (ends_on > starts_on)
);
create unique index terms_one_current_uq on terms (is_current) where is_current;

-- ---------- الحسابات ----------
create table profiles (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('admin','teacher','student','guardian')),
  full_name text not null check (length(btrim(full_name)) between 3 and 120),
  username text,
  password_hash text,
  is_active boolean not null default true,
  must_change_password boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  disabled_at timestamptz,
  constraint profiles_staff_login_ck check (
    (role = 'student' and username is null and password_hash is null)
    or (role <> 'student' and username is not null and password_hash is not null)
  )
);
create unique index profiles_username_uq on profiles (lower(username)) where username is not null;
create index profiles_role_idx on profiles (role) where is_active;
create trigger profiles_touch before update on profiles for each row execute function set_updated_at();

-- جلسات الدخول (يُخزَّن هاش الرمز فقط، لا الرمز نفسه)
create table sessions (
  token_hash text primary key,
  profile_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip text,
  user_agent text
);
create index sessions_profile_idx on sessions (profile_id);

-- محاولات الدخول (حماية من التخمين)
create table login_attempts (
  identifier text primary key,
  attempts integer not null default 0,
  locked_until timestamptz,
  last_attempt_at timestamptz not null default now()
);

-- ---------- المدرسون ----------
create table teachers (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references profiles(id) on delete cascade,
  employee_no text not null unique,
  phone text,
  hired_on date,
  status text not null default 'active' check (status in ('active','suspended','left')),
  created_at timestamptz not null default now()
);

-- ---------- الفصول ----------
create table classes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  grade_level smallint not null check (grade_level between 1 and 3),
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  homeroom_teacher_id uuid references teachers(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (academic_year_id, name)
);

-- ---------- الطلاب ----------
create table students (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references profiles(id) on delete cascade,
  student_code text not null unique,
  birth_date date,
  guardian_phone text,
  status text not null default 'active' check (status in ('active','suspended','graduated','left')),
  enrolled_on date not null default current_date,
  created_at timestamptz not null default now()
);
create index students_code_idx on students (student_code);

-- أكواد الدخول للطلاب (الكود + رقم سري) - الكود الفعّال واحد لكل طالب
create table student_codes (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  code text not null unique,
  pin_hash text not null,
  is_active boolean not null default true,
  issued_by uuid references profiles(id),
  issued_at timestamptz not null default now(),
  revoked_at timestamptz,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  last_used_at timestamptz
);
create unique index student_codes_one_active_uq on student_codes (student_id) where is_active;

-- ---------- توزيع الطلاب على الفصول (يحفظ الانتقال بين الأعوام) ----------
create table enrollments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  status text not null default 'active' check (status in ('active','transferred','completed')),
  from_date date not null default current_date,
  to_date date,
  created_at timestamptz not null default now(),
  unique (student_id, class_id, academic_year_id),
  constraint enrollments_dates_ck check (to_date is null or to_date >= from_date)
);
create unique index enrollments_one_active_uq on enrollments (student_id, academic_year_id) where status = 'active';
create index enrollments_class_idx on enrollments (class_id) where status = 'active';

-- ---------- المواد ----------
create table subjects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  grade_level smallint check (grade_level between 1 and 3),
  max_score_default numeric(6,2) not null default 100 check (max_score_default > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (name, grade_level)
);

-- ---------- إسناد المدرسين ----------
create table teacher_assignments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references teachers(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  unique (teacher_id, subject_id, class_id, academic_year_id)
);
create index teacher_assignments_teacher_idx on teacher_assignments (teacher_id);
create index teacher_assignments_class_idx on teacher_assignments (class_id);

-- ---------- أولياء الأمور ----------
create table guardians (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references profiles(id) on delete cascade,
  phone text not null,
  relation text not null default 'guardian' check (relation in ('father','mother','guardian','other')),
  status text not null default 'active' check (status in ('active','disabled')),
  created_at timestamptz not null default now()
);

create table guardian_students (
  guardian_id uuid not null references guardians(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  relation text,
  verified_by uuid references profiles(id),
  verified_at timestamptz not null default now(),
  primary key (guardian_id, student_id)
);

-- ---------- الامتحانات والدرجات ----------
create table exams (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  subject_id uuid not null references subjects(id),
  class_id uuid not null references classes(id),
  term_id uuid not null references terms(id),
  teacher_id uuid references teachers(id) on delete set null,
  max_score numeric(6,2) not null check (max_score > 0 and max_score <= 1000),
  weight numeric(5,2) not null default 1 check (weight > 0),
  exam_date date,
  status text not null default 'open' check (status in ('open','closed')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index exams_class_idx on exams (class_id);
create index exams_teacher_idx on exams (teacher_id);

create table grades (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references exams(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  score numeric(6,2) check (score >= 0),
  status text not null default 'draft' check (status in ('draft','submitted','approved','returned','published')),
  entered_by uuid references profiles(id),
  entered_at timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_by uuid references profiles(id),
  reviewed_at timestamptz,
  review_note text,
  published_at timestamptz,
  unique (exam_id, student_id)
);
create index grades_exam_status_idx on grades (exam_id, status);
create index grades_student_idx on grades (student_id);

-- التحقق من أن الدرجة لا تتجاوز الدرجة النهائية للامتحان (على مستوى قاعدة البيانات)
create or replace function grades_check_score() returns trigger as $fn$
declare mx numeric;
begin
  if new.score is null then return new; end if;
  select max_score into mx from exams where id = new.exam_id;
  if new.score < 0 then
    raise exception 'grade_negative' using errcode = '23514';
  end if;
  if mx is not null and new.score > mx then
    raise exception 'grade_exceeds_max' using errcode = '23514', detail = format('score=%s max=%s', new.score, mx);
  end if;
  return new;
end;
$fn$ language plpgsql;

drop trigger if exists grades_score_check on grades;
create trigger grades_score_check before insert or update of score on grades
for each row execute function grades_check_score();

-- طلبات تعديل درجة معتمدة
create table grade_change_requests (
  id uuid primary key default gen_random_uuid(),
  grade_id uuid not null references grades(id) on delete cascade,
  requested_by uuid not null references profiles(id),
  reason text not null check (length(btrim(reason)) >= 5),
  proposed_score numeric(6,2) check (proposed_score >= 0),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references profiles(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);

-- ---------- الحضور ----------
create table attendance (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id),
  student_id uuid not null references students(id) on delete cascade,
  attendance_date date not null,
  session_no smallint not null default 1 check (session_no between 1 and 12),
  status text not null check (status in ('present','absent','late','excused')),
  note text,
  recorded_by uuid not null references profiles(id),
  recorded_at timestamptz not null default now(),
  updated_by uuid references profiles(id),
  updated_at timestamptz,
  unique (student_id, subject_id, attendance_date, session_no)
);
create index attendance_class_date_idx on attendance (class_id, attendance_date);
create index attendance_student_idx on attendance (student_id, attendance_date);

-- ---------- الواجبات ----------
create table assignments (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) >= 3),
  description text,
  subject_id uuid not null references subjects(id),
  class_id uuid not null references classes(id),
  teacher_id uuid references teachers(id) on delete set null,
  published_at timestamptz not null default now(),
  due_at timestamptz,
  status text not null default 'published' check (status in ('draft','published','closed')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index assignments_class_idx on assignments (class_id, published_at desc);

-- ---------- الملفات التعليمية ----------
create table educational_files (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  subject_id uuid references subjects(id) on delete set null,
  class_id uuid references classes(id) on delete set null,
  uploaded_by uuid not null references profiles(id),
  storage_path text not null unique,
  original_name text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size > 0),
  visibility text not null default 'class' check (visibility in ('class','school','staff')),
  created_at timestamptz not null default now()
);

-- ---------- الإعلانات ----------
create table announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  audience text not null check (audience in ('school','class','subject','role')),
  class_id uuid references classes(id) on delete cascade,
  subject_id uuid references subjects(id) on delete cascade,
  target_role text check (target_role in ('admin','teacher','student','guardian')),
  publish_at timestamptz not null default now(),
  expires_at timestamptz,
  is_pinned boolean not null default false,
  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  constraint announcements_audience_ck check (
    (audience <> 'class' or class_id is not null) and
    (audience <> 'subject' or subject_id is not null) and
    (audience <> 'role' or target_role is not null)
  ),
  constraint announcements_window_ck check (expires_at is null or expires_at > publish_at)
);
create index announcements_publish_idx on announcements (publish_at desc);

-- ---------- الجدول الدراسي ----------
create table timetable_slots (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id),
  teacher_id uuid references teachers(id) on delete set null,
  term_id uuid not null references terms(id) on delete cascade,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  period_no smallint not null check (period_no between 1 and 12),
  starts_at time not null,
  ends_at time not null,
  unique (class_id, term_id, day_of_week, period_no),
  unique (teacher_id, term_id, day_of_week, period_no),
  constraint timetable_times_ck check (ends_at > starts_at)
);
create index timetable_teacher_idx on timetable_slots (teacher_id, day_of_week);

-- ---------- الرسائل ----------
create table conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('teacher_student','teacher_guardian','admin_teacher','admin_guardian')),
  subject text,
  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  last_message_at timestamptz
);

create table conversation_participants (
  conversation_id uuid not null references conversations(id) on delete cascade,
  profile_id uuid not null references profiles(id) on delete cascade,
  primary key (conversation_id, profile_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  sender_id uuid not null references profiles(id),
  body text not null check (length(body) between 1 and 4000),
  sent_at timestamptz not null default now(),
  read_at timestamptz
);
create index messages_conversation_idx on messages (conversation_id, sent_at);

-- ---------- الإشعارات ----------
create table notifications (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  link text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_profile_idx on notifications (profile_id, is_read, created_at desc);

-- ---------- سجل العمليات ----------
create table audit_logs (
  id bigserial primary key,
  actor_id uuid references profiles(id) on delete set null,
  actor_role text,
  action text not null,
  entity_type text,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  ip text,
  created_at timestamptz not null default now()
);
create index audit_logs_created_idx on audit_logs (created_at desc);
create index audit_logs_actor_idx on audit_logs (actor_id);
create index audit_logs_action_idx on audit_logs (action);

-- ---------- إعدادات المدرسة ----------
create table settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references profiles(id),
  updated_at timestamptz not null default now()
);
