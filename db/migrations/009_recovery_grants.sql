-- 009: صلاحيات جدول طلبات الاستعادة (أُنشئ بعد منح الصلاحيات العامة في 002)
grant insert on recovery_requests to app_auth;
grant select, insert, update, delete on recovery_requests to app_user;
