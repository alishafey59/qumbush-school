-- 023_enqueue_guardian_message.sql
-- إدخال رسالة في طابور أولياء الأمور يتم من مسار المدرس (بعد حفظ الدفتر)،
-- وسياسة RLS على pending_notifications تسمح للمدير فقط، فالإدخال كان يفشل.
-- الحل: دالة SECURITY DEFINER واحدة مسؤولة عن الإدخال، بمسار بحث مثبّت.

create or replace function enqueue_guardian_message(
  p_student_id uuid,
  p_guardian_profile_id uuid,
  p_phone text,
  p_kind text,
  p_body text,
  p_dedupe_key text,
  p_term_id uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_id uuid;
begin
  insert into pending_notifications (student_id, guardian_profile_id, phone, kind, body, dedupe_key, term_id)
  values (p_student_id, p_guardian_profile_id, p_phone, p_kind, p_body, p_dedupe_key, p_term_id)
  on conflict (dedupe_key) do nothing
  returning id into new_id;
  return new_id;
end
$$;

revoke all on function enqueue_guardian_message(uuid, uuid, text, text, text, text, uuid) from public;
grant execute on function enqueue_guardian_message(uuid, uuid, text, text, text, text, uuid) to app_user, app_auth;
