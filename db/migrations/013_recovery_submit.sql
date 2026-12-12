-- 013: تقديم الطلب عبر دالة SECURITY DEFINER
-- (RLS على recovery_requests تمنع دور الدخول من قراءة/دمج الصفوف بنفسه)
create or replace function submit_recovery_request(
  kind text, val text, ip_addr text, ua text, queue_cap integer
) returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
declare pending_count integer;
begin
  select count(*) into pending_count from recovery_requests where status = 'pending' and expires_at > now();
  if pending_count >= queue_cap then
    raise exception 'queue_full' using errcode = 'P0002';
  end if;

  insert into recovery_requests (identifier_kind, identifier_value, profile_id, ip, user_agent)
  values (kind, val, resolve_recovery_target(kind, val), ip_addr, ua)
  on conflict (identifier_kind, identifier_value) where status = 'pending'
  do update set attempt_count = recovery_requests.attempt_count + 1,
                last_attempt_at = now(),
                ip = excluded.ip,
                user_agent = excluded.user_agent;
end;
$fn$;
