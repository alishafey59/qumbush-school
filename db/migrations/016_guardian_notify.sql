-- 016_guardian_notify.sql
-- إشعار ولي الأمر كان لا يصل أبدًا: الاستعلام المباشر على guardian_students يعمل تحت
-- سياسة المدرس (المدير أو ولي الأمر نفسه فقط) فيرجع صفر صفوف بلا أي خطأ،
-- وinsert الإشعارات لا يجد أحدًا فيُدرج صفر صفوف بصمت.
-- الحل: دالتان SECURITY DEFINER بمسار بحث مثبّت، بدل الاستعلام المباشر.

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
     and g.status = 'active'
$$;

create or replace function student_guardian_contacts(student_ids uuid[])
returns table (student_id uuid, phone text, guardian_name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.id,
         coalesce(nullif(btrim(s.guardian_phone), ''), c.phone),
         c.guardian_name
    from students s
    left join lateral (
      select gu.phone, p.full_name as guardian_name
        from guardian_students gs
        join guardians gu on gu.id = gs.guardian_id
        join profiles p on p.id = gu.profile_id
       where gs.student_id = s.id and gu.status = 'active'
       order by gs.verified_at
       limit 1
    ) c on true
   where s.id = any(student_ids)
$$;

revoke all on function guardians_of_students(uuid[]) from public;
revoke all on function student_guardian_contacts(uuid[]) from public;
grant execute on function guardians_of_students(uuid[]) to app_user, app_auth;
grant execute on function student_guardian_contacts(uuid[]) to app_user, app_auth;
