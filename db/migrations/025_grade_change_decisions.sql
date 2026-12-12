-- 025_grade_change_decisions.sql
-- قرار المدير على طلب تصحيح درجة منشورة.
-- كان فيه سياسات select وinsert بس، فالمدير ما كانش يقدر يحدّث الطلب
-- (ولا حتى يقفله بـSELECT ... FOR UPDATE اللي بيلزمه صلاحية تحديث).
-- الاعتماد نفسه بيغيّر الدرجة، والدرجات ليها سياسة تحديث للمدير بالفعل.

drop policy if exists gcr_update_admin on grade_change_requests;
create policy gcr_update_admin on grade_change_requests for update to app_user
  using (is_admin()) with check (is_admin());
