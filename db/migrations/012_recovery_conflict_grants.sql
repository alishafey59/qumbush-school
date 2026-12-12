-- 012: ON CONFLICT DO UPDATE يحتاج قراءة أعمدة القيد — وRLS بلا سياسة قراءة تمنع أي قراءة فعلية
grant select on recovery_requests to app_auth;
