-- «ابدأ من الصفر»: مسح البيانات التجريبية وترك حساب المدير بس.
-- الجداول اللي بتفضل: حسابات المدير، إعدادات المدرسة، سجل العمليات، الترحيلات،
-- عدّادات الحدود، والعام الدراسي/الترم (إعداد مش بيانات). الباقي كله بيتفرّغ.
create or replace function reset_keep_tables() returns text[]
  language sql immutable as $$
    select array['profiles','settings','audit_logs','schema_migrations',
                 'throttle_counters','login_attempts','academic_years','terms']
  $$;

revoke all on function reset_keep_tables() from public;

-- معاينة: إيه اللي هيتمسح وكام صف — المدير يشوف قبل ما يأكّد
create or replace function reset_preview() returns table (tbl text, n bigint)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t text;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  for t in select tablename from pg_tables
            where schemaname = 'public' and tablename <> all (reset_keep_tables())
            order by tablename loop
    return query execute format('select %L::text, count(*)::bigint from %I', t, t);
  end loop;
  return query select 'profiles'::text, count(*)::bigint from profiles where role <> 'admin';
end $$;

revoke all on function reset_preview() from public;
grant execute on function reset_preview() to app_user, app_auth;

-- المسح نفسه. بيرجّع عدد الصفوف الممسوحة لكل جدول (المدير يشوف إيه اللي راح).
create or replace function reset_school_data() returns jsonb
  language plpgsql security definer set search_path = public, pg_temp as $$
declare t text; names text[] := '{}'; counts jsonb := '{}'::jsonb; n bigint;
        keep uuid[]; me uuid := current_profile_id();
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  -- كل حسابات المدير بتفضل (لو فيه أكتر من واحد، ماينفعش نقفل المدرسة برّه)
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

  delete from profiles where not (id = any (keep));
  if array_length(names, 1) is not null then
    execute format('truncate table %s restart identity cascade',
                   (select string_agg(quote_ident(x), ', ') from unnest(names) x));
  end if;
  return counts;
end $$;

revoke all on function reset_school_data() from public;
grant execute on function reset_school_data() to app_user, app_auth;
