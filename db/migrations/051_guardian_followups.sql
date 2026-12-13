-- «قايمة متابعة أولياء الأمور» اليومية.
-- الأسباب اللي بتتحسب من بيانات موجودة: غياب النهاردة، ودرجة اتنشرت النهاردة.
-- (تأخر الواجبات مش محسوب: مفيش جدول تسليم واجبات أصلًا — مش هنخترع سبب.)
create table if not exists guardian_followups (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  followup_date date not null,
  reason text not null,
  note text,
  marked_by uuid not null references profiles(id),
  marked_by_name text not null,
  created_at timestamptz not null default now(),
  unique (student_id, followup_date)
);
create index if not exists guardian_followups_date_idx on guardian_followups (followup_date desc);

alter table guardian_followups enable row level security;
-- مفيش وصول مباشر: القراءة والكتابة عبر الدوال تحت، وكلها بتتحقق من الصلاحية.

-- هل اللي بينادي مسموح له يتابع الطالب ده؟ (مدير = الكل، مدرس = فصله بس)
create or replace function can_follow_student(sid uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp as $$
    select is_admin()
        or (current_role_name() = 'teacher'
            and exists (select 1 from enrollments e
                         where e.student_id = sid and e.status = 'active' and teaches_class(e.class_id)))
  $$;

-- القايمة: مين محتاج مكالمة النهاردة، وبأي سبب، ومين اتكلم معاه خلاص
create or replace function followup_candidates(p_class uuid default null, p_day date default null)
returns table (
  student_id uuid, student_name text, class_id uuid, class_name text,
  guardian_phone text, reasons text[], contacted_at timestamptz, contacted_by text
)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare day date := coalesce(p_day, (now() at time zone 'Africa/Cairo')::date);
begin
  if not (is_admin() or current_role_name() = 'teacher') then
    return;  -- ولي الأمر والطالب: مفيش قايمة
  end if;
  return query
  with scope as (
    select s.id, pr.full_name, e.class_id, c.name as class_name,
           coalesce(nullif(btrim(s.guardian_phone), ''), g.phone) as phone
      from students s
      join profiles pr on pr.id = s.profile_id
      join enrollments e on e.student_id = s.id and e.status = 'active'
      join classes c on c.id = e.class_id
      left join lateral (
        select gg.phone from guardian_students gs join guardians gg on gg.id = gs.guardian_id
         where gs.student_id = s.id and gg.status = 'active'
         order by gg.created_at limit 1
      ) g on true
     where s.status = 'active'
       and (p_class is null or e.class_id = p_class)
       and can_follow_student(s.id)
  ), reasons as (
    select sc.id as sid, 'غياب'::text as reason
      from scope sc
     where exists (select 1 from daily_attendance a
                    where a.student_id = sc.id and a.attendance_date = day and a.status = 'absent')
        or exists (select 1 from attendance a
                    where a.student_id = sc.id and a.attendance_date = day and a.status = 'absent')
    union
    select sc.id, 'درجة جديدة'
      from scope sc
     where exists (select 1 from grades gr
                    where gr.student_id = sc.id and gr.status = 'published'
                      and (gr.published_at at time zone 'Africa/Cairo')::date = day)
  )
  select sc.id, sc.full_name, sc.class_id, sc.class_name, sc.phone,
         array_agg(distinct r.reason order by r.reason),
         f.created_at, f.marked_by_name
    from scope sc
    join reasons r on r.sid = sc.id
    left join guardian_followups f on f.student_id = sc.id and f.followup_date = day
   group by sc.id, sc.full_name, sc.class_id, sc.class_name, sc.phone, f.created_at, f.marked_by_name
   order by sc.class_name, sc.full_name;
end $$;

-- تعليم «اتكلمت مع ولي الأمر»
create or replace function mark_guardian_contact(p_student uuid, p_reason text, p_note text default null, p_day date default null)
returns void
  language plpgsql security definer set search_path = public, pg_temp as $$
declare day date := coalesce(p_day, (now() at time zone 'Africa/Cairo')::date);
        who text;
begin
  if not can_follow_student(p_student) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select full_name into who from profiles where id = current_profile_id();
  insert into guardian_followups (student_id, followup_date, reason, note, marked_by, marked_by_name)
  values (p_student, day, coalesce(nullif(btrim(p_reason), ''), 'متابعة'), nullif(btrim(p_note), ''), current_profile_id(), coalesce(who, '—'))
  on conflict (student_id, followup_date) do update
    set reason = excluded.reason, note = coalesce(excluded.note, guardian_followups.note),
        marked_by = excluded.marked_by, marked_by_name = excluded.marked_by_name, created_at = now();
end $$;

-- التراجع (لو اتعلم بالغلط)
create or replace function unmark_guardian_contact(p_student uuid, p_day date default null)
returns void
  language plpgsql security definer set search_path = public, pg_temp as $$
declare day date := coalesce(p_day, (now() at time zone 'Africa/Cairo')::date);
begin
  if not can_follow_student(p_student) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from guardian_followups where student_id = p_student and followup_date = day;
end $$;

revoke all on function can_follow_student(uuid) from public;
revoke all on function followup_candidates(uuid, date) from public;
revoke all on function mark_guardian_contact(uuid, text, text, date) from public;
revoke all on function unmark_guardian_contact(uuid, date) from public;
grant execute on function can_follow_student(uuid) to app_user, app_auth;
grant execute on function followup_candidates(uuid, date) to app_user, app_auth;
grant execute on function mark_guardian_contact(uuid, text, text, date) to app_user, app_auth;
grant execute on function unmark_guardian_contact(uuid, date) to app_user, app_auth;
