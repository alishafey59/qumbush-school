-- ٠٤٦ كانت بتمسح الحسابات قبل تفريغ الجداول، فـgrades.entered_by (FK على profiles
-- بلا cascade) بيرفض الحذف: «update or delete on table profiles violates foreign
-- key constraint grades_entered_by_fkey». الترتيب الصح: فرّغ الجداول الأول
-- (اللي فيها الإشارات لـprofiles)، وبعدين امسح الحسابات غير المدير.
create or replace function reset_school_data() returns jsonb
  language plpgsql security definer set search_path = public, pg_temp as $$
declare t text; names text[] := '{}'; counts jsonb := '{}'::jsonb; n bigint;
        keep uuid[]; me uuid := current_profile_id();
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  select coalesce(array_agg(id), '{}') into keep from profiles where role = 'admin';
  if me is null or not (me = any (keep)) then
    raise exception 'الحساب الحالي مش مدير' using errcode = '42501';
  end if;

  for t in select tablename from pg_tables
            where schemaname = 'public' and tablename <> all (reset_keep_tables())
            order by tablename loop
    execute format('select count(*) from %I', t) into n;
    counts := counts || jsonb_build_object(t, n);
    names := names || t;
  end loop;
  execute format('select count(*) from profiles where role <> %L', 'admin') into n;
  counts := counts || jsonb_build_object('profiles', n);

  -- ١) تفريغ الجداول
  if array_length(names, 1) is not null then
    execute format('truncate table %s restart identity cascade',
                   (select string_agg(quote_ident(x), ', ') from unnest(names) x));
  end if;
  -- ٢) بعدين الحسابات (مبقاش فيه صف واحد بيشاور عليها)
  delete from profiles where not (id = any (keep));
  return counts;
end $$;

revoke all on function reset_school_data() from public;
grant execute on function reset_school_data() to app_user, app_auth;
