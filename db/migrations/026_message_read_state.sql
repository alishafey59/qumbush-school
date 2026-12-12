-- 026_message_read_state.sql
-- ثقب صلاحيات/باج كان بيمنع حاجتين بصمت:
--   1) تعليم الرسائل كمقروءة: `update messages set read_at = now()` — جدول messages
--      عنده سياسة قراءة وإدراج بس، فالتحديث كان بيرجع صفر صفوف بلا خطأ،
--      وعدّاد «غير مقروء» كان بيفضل ثابت للأبد.
--   2) ترتيب المحادثات: `update conversations set last_message_at = now()` — نفس الحكاية.
-- الاتنين بيمسّوا صفوفًا مملوكة للمستخدم نفسه (عضو المحادثة)، فالسياسة مقصورة عليه.

-- الدالة is_conversation_member موجودة أصلًا من 006 (SECURITY DEFINER)، فبنستخدمها
-- زي ما هي بدل ما نعرّفها تاني — إعادة تعريفها باسم معامل مختلف بتفشل.

drop policy if exists messages_update_read on messages;
create policy messages_update_read on messages for update to app_user
  using (is_conversation_member(conversation_id))
  with check (is_conversation_member(conversation_id));

drop policy if exists conversations_update_member on conversations;
create policy conversations_update_member on conversations for update to app_user
  using (is_conversation_member(id))
  with check (is_conversation_member(id));
