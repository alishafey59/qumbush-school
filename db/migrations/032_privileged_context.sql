-- 032_privileged_context.sql
-- الدوال اللي بتاخد معرّف فصل بقى جوّاها فحص حق — وده كسر حاجة تانية:
-- الاستيراد عند الإقلاع والنسخ الاحتياطي بيشتغلوا **بدور المالك** (بلا ملف مستخدم)،
-- فالفحص كان بيرجّع صفر صفوف لهم كمان.
-- الفرق بين «مالك» و«مستخدم» هو الدور الفعلي في القاعدة، مش وجود profile.
-- ملاحظة مهمة: ما ينفعش نستخدم current_user، لأن جوه SECURITY DEFINER بيبقى المالك
-- حتى لو الطلب جاي من مستخدم. الدليل الحقيقي هو وجود سياق مستخدم (app.profile_id).
create or replace function is_privileged() returns boolean
  language sql stable
  as $$ select coalesce(current_setting('app.profile_id', true), '') = '' $$;

create or replace function class_active_students(cid uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
    select case
      when is_privileged() or is_admin() or teaches_class(cid) or covers_class(cid) then
        (select count(*)::int from enrollments e join students s on s.id = e.student_id
          where e.class_id = cid and e.status = 'active' and s.status = 'active')
      else 0
    end
  $$;

create or replace function class_enrollments(cid uuid)
  returns table (student_id uuid)
  language sql stable security definer set search_path = public, pg_temp
  as $$
    select e.student_id
      from enrollments e join students s on s.id = e.student_id
     where (is_privileged() or is_admin() or teaches_class(cid) or covers_class(cid))
       and e.class_id = cid and e.status = 'active' and s.status = 'active'
  $$;

grant execute on function is_privileged() to app_user;
grant execute on function class_active_students(uuid) to app_user;
grant execute on function class_enrollments(uuid) to app_user;
