-- 043_least_privilege.sql
-- آخر دالتين لسه ممنوحين لـapp_auth (يعني «من غير جلسة»):
--   guardians_of_students  → ممنوحة للقراءة بلا جلسة (حراستها بترفض، بس مفيش داعي للترخيص)
--   enqueue_guardian_message → كانت بتسمح بإدراج رسائل في طابور أولياء الأمور بلا جلسة
-- الاتنين بيتنادوا من الكود بجلسة مستخدم بس، فبنشيل app_auth ونضيف حراسة للأخيرة.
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
  if not (
    is_privileged() or is_admin() or is_guardian_of(p_student_id)
    or exists (
      select 1 from enrollments e
        join teacher_assignments ta on ta.class_id = e.class_id
       where e.student_id = p_student_id and e.status = 'active'
         and ta.teacher_id = current_teacher_id()
    )
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  insert into pending_notifications (student_id, guardian_profile_id, phone, kind, body, dedupe_key, term_id)
  values (p_student_id, p_guardian_profile_id, p_phone, p_kind, p_body, p_dedupe_key, p_term_id)
  on conflict (dedupe_key) do nothing
  returning id into new_id;
  return new_id;
end
$$;

revoke all on function enqueue_guardian_message(uuid, uuid, text, text, text, text, uuid) from public;
revoke all on function enqueue_guardian_message(uuid, uuid, text, text, text, text, uuid) from app_auth;
grant execute on function enqueue_guardian_message(uuid, uuid, text, text, text, text, uuid) to app_user;

revoke all on function guardians_of_students(uuid[]) from app_auth;
grant execute on function guardians_of_students(uuid[]) to app_user;
