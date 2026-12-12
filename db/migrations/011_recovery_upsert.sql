-- 011: دمج الطلبات المكررة يحتاج صلاحية تعديل محدودة لدور الدخول
grant update (attempt_count, last_attempt_at, ip, user_agent) on recovery_requests to app_auth;
drop policy if exists recovery_public_upsert on recovery_requests;
create policy recovery_public_upsert on recovery_requests for update to app_auth
  using (status = 'pending') with check (status = 'pending');
