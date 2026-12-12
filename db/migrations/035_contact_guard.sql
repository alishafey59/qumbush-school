-- 035_contact_guard.sql
-- `purge_recovery()` كانت SECURITY DEFINER بلا فحص: أي مستخدم داخل يقدر يعدّل/يمسح
-- طلبات استعادة الدخول. بقت للمالك والمدير بس.
--
-- ملاحظة عن `profile_contact(uuid)`: جرّبت أقفلها بشرط (صاحب الحساب/المدير/المالك)،
-- لكن مسار الرسائل بيقرا **دور** الطرف التاني ومعرّفاته قبل ما يقرر العلاقة، فالقفل
-- الضيق كسر المراسلة (اختبارات المراسلة وقعت). فبترجع زي ما هي لحد ما تتعمل نسخة
-- بتتحقق من العلاقة نفسها جوه الدالة — مسجّلة كمهمة مفتوحة، مش مقفولة.

create or replace function purge_recovery() returns integer
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare n integer;
begin
  if not (is_privileged() or is_admin()) then
    return 0;
  end if;
  update recovery_requests set status = 'rejected', note = coalesce(note, 'انتهت صلاحية الطلب')
   where status = 'pending' and expires_at < now();
  delete from recovery_requests where requested_at < now() - interval '30 days';
  get diagnostics n = row_count;
  delete from throttle_counters where window_start < now() - interval '1 day';
  return n;
end $fn$;

grant execute on function purge_recovery() to app_user;
