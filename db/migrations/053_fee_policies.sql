-- المسارات بتقرأ البنود والدفعات مباشرة (قراءة بس)، والإدخال والتعديل بيمشوا عبر
-- الدوال اللي بتتأكد من الصلاحية. فمحتاجين سياسات RLS للمدير: من غيرها القراءة
-- المباشرة بترجع صفر صفوف، وحارس الصلاحيات بيرفض الترحيل أصلًا.
drop policy if exists fee_items_admin on fee_items;
create policy fee_items_admin on fee_items for all to app_user
  using (is_admin()) with check (is_admin());

drop policy if exists fee_payments_admin_read on fee_payments;
create policy fee_payments_admin_read on fee_payments for select to app_user
  using (is_admin());
