-- 029_class_enrollments.sql
-- البديل بيسجّل حضور الحصة اللي غطّاها، لكن التحقق من «الطالب ضمن الفصل» كان بيقرأ
-- enrollments تحت RLS — والبديل مش مدرس الفصل، فالقراءة ترجع صفر صفوف، فيرفض
-- الطالب بخطأ «ليس ضمن هذا الفصل». الدالة دي بتقرأ قايمة الفصل بصلاحية المالك،
-- والمسار بيستخدمها للتحقق بس (مش بيرجّع القايمة لأحد).
create or replace function class_enrollments(cid uuid)
  returns table (student_id uuid)
  language sql stable security definer set search_path = public, pg_temp
  as $$
    select e.student_id
      from enrollments e join students s on s.id = e.student_id
     where e.class_id = cid and e.status = 'active' and s.status = 'active'
  $$;

grant execute on function class_enrollments(uuid) to app_user;
