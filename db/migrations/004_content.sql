-- 004: صلاحيات حذف الملفات وإدارة المحتوى
drop policy if exists files_delete on educational_files;
create policy files_delete on educational_files for delete to app_user
  using (is_admin() or uploaded_by = current_profile_id());

drop policy if exists files_update on educational_files;
create policy files_update on educational_files for update to app_user
  using (is_admin() or uploaded_by = current_profile_id())
  with check (is_admin() or uploaded_by = current_profile_id());
