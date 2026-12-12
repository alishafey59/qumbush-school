-- 008: استعادة الدخول بدون أي خدمة مدفوعة
-- المستخدم يطلب، والمدرسة تصادق بالعين، والمدير يصدر بيانات دخول جديدة.

alter table profiles add column if not exists phone text;
update profiles p set phone = t.phone from teachers t where t.profile_id = p.id and p.phone is null;
update profiles p set phone = g.phone from guardians g where g.profile_id = p.id and p.phone is null;
create unique index if not exists profiles_phone_uq on profiles (regexp_replace(phone, '[^0-9]', '', 'g'))
  where phone is not null and phone <> '';

create table if not exists recovery_requests (
  id uuid primary key default gen_random_uuid(),
  identifier_kind text not null check (identifier_kind in ('code','phone')),
  identifier_value text not null,
  profile_id uuid references profiles(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','completed','rejected')),
  ip text,
  user_agent text,
  requested_at timestamptz not null default now(),
  handled_by uuid references profiles(id) on delete set null,
  handled_at timestamptz,
  note text
);
create index if not exists recovery_status_idx on recovery_requests (status, requested_at desc);

alter table recovery_requests enable row level security;

-- الطلب نفسه عام (صفحة «نسيت كلمة المرور»)، لكن لا أحد يقرأ الطلبات إلا الإدارة
drop policy if exists recovery_public_insert on recovery_requests;
create policy recovery_public_insert on recovery_requests for insert to app_auth with check (true);

drop policy if exists recovery_admin_all on recovery_requests;
create policy recovery_admin_all on recovery_requests for all to app_user
  using (is_admin()) with check (is_admin());

-- يحوّل الكود أو الرقم إلى حساب، بدون كشف النتيجة للمستخدم
create or replace function resolve_recovery_target(kind text, value text)
returns uuid language sql stable security definer set search_path = public, pg_temp
as $$
  select case
    when kind = 'code' then (
      select s.profile_id from student_codes sc
        join students s on s.id = sc.student_id
       where sc.is_active and upper(sc.code) = upper(btrim(value)) limit 1)
    when kind = 'phone' then (
      select p.id from profiles p
       where p.is_active
         and regexp_replace(coalesce(p.phone,''), '[^0-9]', '', 'g') = regexp_replace(value, '[^0-9]', '', 'g')
         and regexp_replace(value, '[^0-9]', '', 'g') <> ''
       limit 1)
  end
$$;
