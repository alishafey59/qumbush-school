-- 033_is_privileged_ctx.sql
-- تصحيح 032: `current_user` مش دليل على «مالك»، لأن أي دالة SECURITY DEFINER
-- بتشتغل باسم المالك حتى لو الطلب جاي من مستخدم — فالفحص كان بيعدّي للجميع.
-- الدليل الصح هو وجود سياق مستخدم: من غيره (إقلاع/نسخ/ترحيل) إحنا في سياق مالك.
create or replace function is_privileged() returns boolean
  language sql stable
  as $$ select coalesce(current_setting('app.profile_id', true), '') = '' $$;

grant execute on function is_privileged() to app_user;
