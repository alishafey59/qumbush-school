-- 006: عضوية المحادثة عبر دالة SECURITY DEFINER
-- (استعلام conversation_participants داخل سياسته يسبب infinite recursion)
create or replace function is_conversation_member(cid uuid) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (
        select 1 from conversation_participants
         where conversation_id = cid and profile_id = current_profile_id()) $$;

drop policy if exists cp_select on conversation_participants;
create policy cp_select on conversation_participants for select to app_user using (
  is_admin() or profile_id = current_profile_id() or is_conversation_member(conversation_id)
);

drop policy if exists messages_select on messages;
create policy messages_select on messages for select to app_user using (
  is_admin() or is_conversation_member(conversation_id)
);

drop policy if exists messages_insert on messages;
create policy messages_insert on messages for insert to app_user with check (
  sender_id = current_profile_id() and is_conversation_member(conversation_id)
);

drop policy if exists conv_select on conversations;
create policy conv_select on conversations for select to app_user using (
  is_admin() or created_by = current_profile_id() or is_conversation_member(conversations.id)
);
