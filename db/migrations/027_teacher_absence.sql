-- 027_teacher_absence.sql
-- غياب المدرس والبديل.
-- المشكلة الحقيقية: مدرس بيغيب الصبح، والمدير محتاج يعرف في دقيقة مين الحصص اللي
-- بقت من غير مدرس ومين فاضي ياخدها. القايمة بتتولّد من الجدول نفسه، مش من دماغه.
-- (018 و019 محجوزان للناشر.)

create table if not exists teacher_absences (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references teachers(id) on delete cascade,
  absence_date date not null,
  kind text not null check (kind in ('full_day', 'period')),
  period_no smallint,
  reason text,
  recorded_by uuid not null references profiles(id),
  recorded_by_role text not null check (recorded_by_role in ('admin', 'teacher')),
  created_at timestamptz not null default now(),
  constraint teacher_absences_kind_ck check (
    (kind = 'full_day' and period_no is null) or
    (kind = 'period' and period_no between 1 and 12)
  )
);

-- يوم كامل مرة واحدة، والحصة الواحدة مرة واحدة
create unique index if not exists teacher_absences_full_day_uniq
  on teacher_absences (teacher_id, absence_date) where kind = 'full_day';
create unique index if not exists teacher_absences_period_uniq
  on teacher_absences (teacher_id, absence_date, period_no) where kind = 'period';

create table if not exists lesson_coverages (
  id uuid primary key default gen_random_uuid(),
  absence_id uuid not null references teacher_absences(id) on delete cascade,
  slot_id uuid not null references timetable_slots(id) on delete cascade,
  lesson_date date not null,
  period_no smallint not null,
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id),
  absent_teacher_id uuid not null references teachers(id) on delete cascade,
  substitute_teacher_id uuid references teachers(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'assigned')),
  assigned_by uuid references profiles(id),
  assigned_at timestamptz,
  created_at timestamptz not null default now(),
  unique (absence_id, slot_id),
  constraint lesson_coverages_assigned_ck check (
    (status = 'open' and substitute_teacher_id is null) or
    (status = 'assigned' and substitute_teacher_id is not null and assigned_at is not null)
  )
);

-- القاعدة اللي طلبها المدير: البديل ماياخدش حصتين في نفس الوقت.
-- الفحص في الكود بيرجّع رسالة مفهومة، والفهرس ده بيمنع التسريب لو الكود اتعدّى.
create unique index if not exists lesson_coverages_one_per_period
  on lesson_coverages (substitute_teacher_id, lesson_date, period_no)
  where substitute_teacher_id is not null;

create index if not exists lesson_coverages_open_idx on lesson_coverages (lesson_date, status);
create index if not exists lesson_coverages_sub_idx on lesson_coverages (substitute_teacher_id, lesson_date);

alter table teacher_absences enable row level security;
alter table lesson_coverages enable row level security;

-- ---------- السياسات ----------
drop policy if exists absences_select on teacher_absences;
create policy absences_select on teacher_absences for select to app_user using (
  is_admin() or teacher_id = current_teacher_id()
);

-- المدرس يسجّل غيابه هو بس؛ غياب غيره للمدير
drop policy if exists absences_insert on teacher_absences;
create policy absences_insert on teacher_absences for insert to app_user with check (
  is_admin() or (current_role_name() = 'teacher' and teacher_id = current_teacher_id() and recorded_by_role = 'teacher')
);

drop policy if exists absences_delete on teacher_absences;
create policy absences_delete on teacher_absences for delete to app_user using (is_admin());

drop policy if exists coverages_select on lesson_coverages;
create policy coverages_select on lesson_coverages for select to app_user using (
  is_admin() or substitute_teacher_id = current_teacher_id() or absent_teacher_id = current_teacher_id()
);

drop policy if exists coverages_insert on lesson_coverages;
create policy coverages_insert on lesson_coverages for insert to app_user with check (is_admin());

drop policy if exists coverages_update on lesson_coverages;
create policy coverages_update on lesson_coverages for update to app_user
  using (is_admin()) with check (is_admin());

drop policy if exists coverages_delete on lesson_coverages;
create policy coverages_delete on lesson_coverages for delete to app_user using (is_admin());

grant select, insert, update, delete on teacher_absences, lesson_coverages to app_user;

-- ---------- توليد الحصص المكشوفة ----------
-- المدرس بيسجّل غيابه بنفسه، وسياسة الإدراج في lesson_coverages للمدير بس.
-- فالتوليد بيحصل جوه دالة SECURITY DEFINER، وهي نفسها بتتأكد إن اللي بينادي
-- إما مدير أو صاحب الغياب — مش باب خلفي للصلاحيات.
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

  insert into lesson_coverages (absence_id, slot_id, lesson_date, period_no, class_id, subject_id, absent_teacher_id)
  select a.id, ts.id, a.absence_date, ts.period_no, ts.class_id, ts.subject_id, a.teacher_id
    from timetable_slots ts
   where ts.teacher_id = a.teacher_id
     and ts.day_of_week = extract(dow from a.absence_date)::int
     and (a.kind = 'full_day' or ts.period_no = a.period_no)
  on conflict (absence_id, slot_id) do nothing;

  get diagnostics n = row_count;
  return n;
end $$;

grant execute on function generate_absence_coverages(uuid) to app_user;
