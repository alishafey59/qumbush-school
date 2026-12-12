-- 042_recovery_submit_inline.sql
-- 039 شالت `resolve_recovery_target` (كانت بترجّع معرّف بروفايل لأي حد بلا جلسة)،
-- و`submit_recovery_request` كانت بتناديها من جوّاها. بنعيد كتابتها ببحث داخلي
-- **جوه الدالة** — المعرّف عمره ما بيخرج لأي مستخدم، الطلب بس هو اللي بيتسجل.
create or replace function submit_recovery_request(
  kind text, val text, ip_addr text, ua text, queue_cap integer
) returns void language plpgsql security definer set search_path = public, pg_temp as $fn$
declare pending_count integer; target uuid;
begin
  select count(*) into pending_count from recovery_requests where status = 'pending' and expires_at > now();
  if pending_count >= queue_cap then
    raise exception 'queue_full' using errcode = 'P0002';
  end if;

  if kind = 'code' then
    select s.profile_id into target
      from student_codes sc join students s on s.id = sc.student_id
     where sc.is_active and upper(sc.code) = upper(btrim(val)) limit 1;
  elsif kind = 'phone' then
    select p.id into target
      from profiles p
     where p.is_active
       and regexp_replace(coalesce(p.phone,''), '[^0-9]', '', 'g') = regexp_replace(val, '[^0-9]', '', 'g')
       and regexp_replace(val, '[^0-9]', '', 'g') <> ''
     limit 1;
  end if;

  insert into recovery_requests (identifier_kind, identifier_value, profile_id, ip, user_agent)
  values (kind, val, target, ip_addr, ua)
  on conflict (identifier_kind, identifier_value) where status = 'pending'
  do update set attempt_count = recovery_requests.attempt_count + 1,
                last_attempt_at = now(),
                ip = excluded.ip,
                user_agent = excluded.user_agent;
end;
$fn$;

revoke all on function submit_recovery_request(text, text, text, text, integer) from public;
grant execute on function submit_recovery_request(text, text, text, text, integer) to app_auth, app_user;
