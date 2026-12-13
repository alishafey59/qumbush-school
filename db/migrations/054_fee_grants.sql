-- الجداول الجديدة محتاجة منح صريح لدور التطبيق (زي باقي الجداول في المشروع)،
-- وإلا القراءة/الكتابة بترفض بـ«permission denied» حتى مع وجود سياسة RLS.
grant select, insert, update on fee_items to app_user;
grant select, insert, update on fee_payments to app_user;
grant usage, select on sequence fee_receipt_seq to app_user;
