-- 005: منشئ المحادثة يراها قبل إضافة المشاركين (مطلوب لـ RETURNING عند الإنشاء)
drop policy if exists conv_select on conversations;
create policy conv_select on conversations for select to app_user using (
  is_admin()
  or created_by = current_profile_id()
  or exists (select 1 from conversation_participants cp where cp.conversation_id = conversations.id and cp.profile_id = current_profile_id())
);
