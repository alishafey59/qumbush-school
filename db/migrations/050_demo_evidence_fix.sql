-- ٠٤٩ كانت بتقرا students.full_name، والاسم في profiles.full_name مش في students.
-- النتيجة: دالة «الدليل» كانت بترمي استثناء، فمعاينة «ابدأ من الصفر» ترجع ٥٠٠.
create or replace function demo_data_evidence() returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare marker boolean; forced int; demo_names int;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  select exists (select 1 from settings where key = 'demo_seeded') into marker;
  select count(*)::int into forced from profiles where must_change_password and role <> 'admin';
  select count(*)::int into demo_names
    from students s join profiles p on p.id = s.profile_id
   where p.full_name like '%تجربة%';
  return jsonb_build_object('marker', marker, 'forcedPasswordChange', forced, 'demoNames', demo_names,
                            'detected', marker or forced > 0 or demo_names > 0);
end $$;

revoke all on function demo_data_evidence() from public;
grant execute on function demo_data_evidence() to app_user, app_auth;
