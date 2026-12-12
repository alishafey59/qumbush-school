-- 015: الطالب يعدّل رقم ولي أمره فقط — عبر دالة محدودة بدل منح تحديث عام على students
create or replace function set_my_guardian_phone(new_phone text) returns void
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare sid uuid;
begin
  sid := current_student_id();
  if sid is null then raise exception 'no_student_row' using errcode = 'P0003'; end if;
  update students set guardian_phone = new_phone where id = sid;
end;
$fn$;
