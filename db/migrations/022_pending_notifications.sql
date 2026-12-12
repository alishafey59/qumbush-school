-- 022_pending_notifications.sql
-- طابور رسائل أولياء الأمور: النظام يجهّز النص، والمدير يبعته بضغطة من واتسابه.
-- لا إرسال تلقائي من السيرفر: WhatsApp Business API محتاج حساب Meta ودفع.
-- لو جالنا تمويل: تُستبدل واجهة الإرسال بـWhatsApp Cloud API وتُقرأ الصفوف من نفس الجدول
-- (phone, body, kind, dedupe_key) — البنية جاهزة، ولا حاجة لإعادة كتابة.
-- (018 و019 محجوزان للناشر.)

create table if not exists pending_notifications (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  guardian_profile_id uuid references profiles(id) on delete set null,
  phone text not null,
  kind text not null check (kind in ('absence', 'term_result')),
  body text not null,
  dedupe_key text not null unique,
  term_id uuid references terms(id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  sent_by uuid references profiles(id)
);

create index if not exists pending_notifications_open_idx on pending_notifications (sent_at, created_at desc);

alter table pending_notifications enable row level security;

drop policy if exists pending_admin on pending_notifications;
create policy pending_admin on pending_notifications for all to app_user
  using (is_admin()) with check (is_admin());

grant select, insert, update, delete on pending_notifications to app_user;
