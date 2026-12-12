-- 036_profile_contact_restore.sql
-- 035 كانت قفلت profile_contact بشرط (صاحب الحساب/المدير/المالك) — وده كسر مسار
-- الرسائل: المسار بيقرا دور الطرف التاني ومعرّفاته قبل ما يقرر العلاقة، فبقى
-- يرفض مدرس الفصل نفسه. الترحيل ده بيرجّع التعريف الأصلي، والقفل الحقيقي
-- محتاج دالة بتتحقق من العلاقة نفسها جوّاها (مهمة مفتوحة، مش مقفولة).
create or replace function profile_contact(pid uuid)
returns table (role text, teacher_id uuid, student_id uuid, guardian_id uuid, is_active boolean)
language sql stable security definer set search_path = public, pg_temp
as $$
  select p.role, t.id, s.id, g.id, p.is_active
    from profiles p
    left join teachers t on t.profile_id = p.id
    left join students s on s.profile_id = p.id
    left join guardians g on g.profile_id = p.id
   where p.id = pid
$$;

grant execute on function profile_contact(uuid) to app_user;
