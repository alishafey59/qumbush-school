-- المسح كان بيفرّغ جدول sessions كمان، يعني المدير اللي ضغط الزرار بيتقفل برّه
-- في نفس اللحظة اللي المفروض يشوف فيها نتيجة العملية وينزّل النسخة اللي اتاخدت
-- قبلها. جلسات الحسابات الممسوحة بتتمسح أصلًا مع حذف profiles (cascade)،
-- فمش محتاجين نفرّغ الجدول كله.
create or replace function reset_keep_tables() returns text[]
  language sql immutable as $$
    select array['profiles','settings','audit_logs','schema_migrations',
                 'throttle_counters','login_attempts','academic_years','terms','sessions']
  $$;

revoke all on function reset_keep_tables() from public;
