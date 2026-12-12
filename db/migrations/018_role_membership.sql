-- =============================================================
-- 018: عضوية الأدوار المحدودة في دور الاتصال
-- على Postgres المُدار (Neon/Supabase) لا يكون مستخدم الاتصال superuser،
-- فـ SET ROLE app_user/app_auth يفشل بدون عضوية صريحة.
-- هذا الترحيل يمنح دور الاتصال الحالي عضوية الدورين المحدودين فقط.
-- =============================================================
do $do$
begin
  execute format('grant app_user to %I', current_user);
  execute format('grant app_auth to %I', current_user);
end
$do$;
