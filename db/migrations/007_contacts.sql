-- 007: ولي الأمر يحتاج رؤية الإدارة ومدرسي أبنائه، ورسائل تحتاج قراءة هوية الطرف الآخر
create or replace function profile_contact(pid uuid)
returns table (role text, teacher_id uuid, student_id uuid, guardian_id uuid, is_active boolean)
language sql stable security definer set search_path = public, pg_temp
as $$
  select p.role, t.id, s.id, g.id, p.is_active
    from profiles p
    left join teachers t on t.profile_id = p.id
    left join students s on s.profile_id = p.id
    left join guardians g on g.profile_id = p.id
   where p.id = pid
$$;

drop policy if exists profiles_select on profiles;
create policy profiles_select on profiles for select to app_user using (
  id = current_profile_id()
  or is_admin()
  or (current_role_name() = 'teacher' and (
        exists (select 1 from teachers t where t.profile_id = profiles.id)
        or exists (select 1 from students s join enrollments e on e.student_id = s.id
                    where s.profile_id = profiles.id and e.status = 'active' and teaches_class(e.class_id))))
  or (current_role_name() = 'guardian' and (
        profiles.role = 'admin'
        or exists (select 1 from students s where s.profile_id = profiles.id and is_guardian_of(s.id))
        or exists (select 1 from teachers t
                     join teacher_assignments ta on ta.teacher_id = t.id
                     join enrollments e on e.class_id = ta.class_id and e.status = 'active'
                     join guardian_students gs on gs.student_id = e.student_id
                    where t.profile_id = profiles.id and gs.guardian_id = current_guardian_id())))
  or (current_role_name() = 'student' and exists (select 1 from teachers t where t.profile_id = profiles.id))
);
