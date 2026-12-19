-- قايمة المتابعة على مدى أيام (نسخة العرض بتعرض آخر ٧ أيام عشان تفضل مليانة).
-- نفس منطق followup_candidates بالظبط، بس بنطاق تاريخ بدل يوم واحد.
create or replace function followup_candidates_range(p_class uuid default null, p_days int default 1)
returns table(student_id uuid, student_name text, class_id uuid, class_name text, guardian_phone text, reasons text[], contacted_at timestamp with time zone, contacted_by text)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  day date := (now() at time zone 'Africa/Cairo')::date;
  span int := greatest(1, least(coalesce(p_days, 1), 31));
  from_day date := day - (greatest(1, least(coalesce(p_days, 1), 31)) - 1);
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
                    where a.student_id = sc.id and a.attendance_date between from_day and day and a.status = 'absent')
        or exists (select 1 from attendance a
                    where a.student_id = sc.id and a.attendance_date between from_day and day and a.status = 'absent')
    union
    select sc.id, 'درجة جديدة'
      from scope sc
     where exists (select 1 from grades gr
                    where gr.student_id = sc.id and gr.status = 'published'
                      and (gr.published_at at time zone 'Africa/Cairo')::date between from_day and day)
  )
  select sc.id, sc.full_name, sc.class_id, sc.class_name, sc.phone,
         array_agg(distinct r.reason order by r.reason),
         f.created_at, f.marked_by_name
    from scope sc
    join reasons r on r.sid = sc.id
    left join lateral (
      select gf.created_at, gf.marked_by_name
        from guardian_followups gf
       where gf.student_id = sc.id and gf.followup_date between from_day and day
       order by gf.created_at desc limit 1
    ) f on true
   group by sc.id, sc.full_name, sc.class_id, sc.class_name, sc.phone, f.created_at, f.marked_by_name
   order by sc.class_name, sc.full_name;
end $$;

revoke all on function followup_candidates_range(uuid, int) from public;
grant execute on function followup_candidates_range(uuid, int) to app_user, app_auth;
