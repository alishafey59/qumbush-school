-- المصروفات: بنود + دفعات + رصيد. بسيطة عن قصد: مفيش فوائد ولا جزاء تأخير ولا أقساط.
-- المستحق = مجموع البنود السارية على الطالب (بند المدرسة + بند فصله).
-- المدفوع = مجموع الدفعات غير الملغاة. المتبقي = الفرق.
create sequence if not exists fee_receipt_seq start 1000;

create table if not exists fee_items (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) >= 3),
  amount numeric(10,2) not null check (amount > 0),
  scope text not null default 'class' check (scope in ('school','class')),
  class_id uuid references classes(id) on delete cascade,
  due_date date not null,
  is_active boolean not null default true,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  check ((scope = 'school' and class_id is null) or (scope = 'class' and class_id is not null))
);
create index if not exists fee_items_due_idx on fee_items (due_date);

create table if not exists fee_payments (
  id uuid primary key default gen_random_uuid(),
  receipt_no text not null unique,
  student_id uuid not null references students(id) on delete cascade,
  fee_item_id uuid references fee_items(id) on delete set null,
  amount numeric(10,2) not null check (amount <> 0),
  paid_at date not null,
  method text not null check (method in ('cash','vodafone','instapay','transfer','other')),
  note text,
  recorded_by uuid not null references profiles(id),
  recorded_by_name text not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references profiles(id),
  voided_by_name text,
  void_reason text
);
create index if not exists fee_payments_student_idx on fee_payments (student_id, paid_at desc);
create index if not exists fee_payments_paid_idx on fee_payments (paid_at desc);

alter table fee_items enable row level security;
alter table fee_payments enable row level security;
-- مفيش سياسات: الوصول كله عبر الدوال اللي تحت، وكلها بترفض غير المدير.

-- ---------- المستحق والمدفوع والمتبقي ----------
create or replace function fee_balance(p_student uuid)
returns table (due numeric, paid numeric, remaining numeric, oldest_due date)
  language sql stable security definer set search_path = public, pg_temp as $$
    with items as (
      select sum(fi.amount) as amount, min(fi.due_date) as first_due
        from fee_items fi
       where fi.is_active
         and (fi.scope = 'school'
              or exists (select 1 from enrollments e
                          where e.student_id = p_student and e.status = 'active' and e.class_id = fi.class_id))
    ), pays as (
      select coalesce(sum(fp.amount), 0) as amount from fee_payments fp
       where fp.student_id = p_student and fp.voided_at is null
    )
    select coalesce((select amount from items), 0)::numeric,
           (select amount from pays)::numeric,
           (coalesce((select amount from items), 0) - (select amount from pays))::numeric,
           (select first_due from items)
  $$;

-- ---------- المتأخرات: كل طالب عليه فلوس ----------
create or replace function fee_outstanding(p_class uuid default null)
returns table (student_id uuid, student_name text, class_id uuid, class_name text,
               due numeric, paid numeric, remaining numeric, oldest_due date)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
    select b.student_id, b.student_name, b.class_id, b.class_name, b.due, b.paid, b.remaining, b.oldest_due
      from (
        select s.id as student_id, pr.full_name as student_name, e.class_id, c.name as class_name,
               (select f.due from fee_balance(s.id) f) as due,
               (select f.paid from fee_balance(s.id) f) as paid,
               (select f.remaining from fee_balance(s.id) f) as remaining,
               (select f.oldest_due from fee_balance(s.id) f) as oldest_due
          from students s
          join profiles pr on pr.id = s.profile_id
          join enrollments e on e.student_id = s.id and e.status = 'active'
          join classes c on c.id = e.class_id
         where s.status = 'active'
           and (p_class is null or e.class_id = p_class)
      ) b
     where b.due > 0 and b.remaining > 0
     order by b.remaining desc, b.student_name;
end $$;

-- ---------- ملخص الشهر ----------
create or replace function fee_summary(p_month date default null)
returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare month_start date := date_trunc('month', coalesce(p_month, (now() at time zone 'Africa/Cairo')::date))::date;
        month_end date := (date_trunc('month', coalesce(p_month, (now() at time zone 'Africa/Cairo')::date)) + interval '1 month')::date;
        collected numeric; outstanding numeric; cnt int;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  select coalesce(sum(amount), 0), count(*) into collected, cnt
    from fee_payments where voided_at is null and paid_at >= month_start and paid_at < month_end;
  select coalesce(sum((select f.remaining from fee_balance(s.id) f)), 0) into outstanding
    from students s where s.status = 'active';
  return jsonb_build_object('monthStart', month_start, 'monthEnd', month_end,
                            'collected', collected, 'paymentsCount', cnt, 'outstanding', outstanding);
end $$;

-- ---------- تسجيل دفعة ----------
create or replace function record_fee_payment(p_student uuid, p_item uuid, p_amount numeric,
                                              p_paid_at date, p_method text, p_note text default null)
returns uuid
  language plpgsql security definer set search_path = public, pg_temp as $$
declare new_id uuid; who text; receipt text;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_amount is null or p_amount = 0 then raise exception 'المبلغ لازم يكون أكبر من صفر' using errcode = '22023'; end if;
  if p_paid_at is null then raise exception 'تاريخ الدفعة مطلوب' using errcode = '22023'; end if;
  if p_method not in ('cash','vodafone','instapay','transfer','other') then
    raise exception 'طريقة دفع غير معروفة' using errcode = '22023';
  end if;
  select full_name into who from profiles where id = current_profile_id();
  receipt := 'R-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('fee_receipt_seq')::text, 6, '0');
  insert into fee_payments (receipt_no, student_id, fee_item_id, amount, paid_at, method, note, recorded_by, recorded_by_name)
  values (receipt, p_student, p_item, p_amount, p_paid_at, p_method, nullif(btrim(p_note), ''), current_profile_id(), coalesce(who, '—'))
  returning id into new_id;
  return new_id;
end $$;

-- ---------- إلغاء دفعة (بلا حذف) ----------
create or replace function void_fee_payment(p_payment uuid, p_reason text)
returns void
  language plpgsql security definer set search_path = public, pg_temp as $$
declare who text;
begin
  if not is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'سبب الإلغاء مطلوب' using errcode = '22023';
  end if;
  select full_name into who from profiles where id = current_profile_id();
  update fee_payments
     set voided_at = now(), voided_by = current_profile_id(), voided_by_name = coalesce(who, '—'),
         void_reason = btrim(p_reason)
   where id = p_payment and voided_at is null;
  if not found then raise exception 'الدفعة غير موجودة أو ملغاة بالفعل' using errcode = '22023'; end if;
end $$;

-- ---------- ولي الأمر: متبقي ابنه بس ----------
create or replace function guardian_balance(p_student uuid default null)
returns table (student_id uuid, student_name text, due numeric, paid numeric, remaining numeric)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
    select s.id, pr.full_name,
           (select f.due from fee_balance(s.id) f),
           (select f.paid from fee_balance(s.id) f),
           (select f.remaining from fee_balance(s.id) f)
      from students s
      join profiles pr on pr.id = s.profile_id
     where is_guardian_of(s.id)
       and (p_student is null or s.id = p_student);
end $$;

revoke all on function fee_balance(uuid) from public;
revoke all on function fee_outstanding(uuid) from public;
revoke all on function fee_summary(date) from public;
revoke all on function record_fee_payment(uuid, uuid, numeric, date, text, text) from public;
revoke all on function void_fee_payment(uuid, text) from public;
revoke all on function guardian_balance(uuid) from public;
grant execute on function fee_balance(uuid) to app_user, app_auth;
grant execute on function fee_outstanding(uuid) to app_user, app_auth;
grant execute on function fee_summary(date) to app_user, app_auth;
grant execute on function record_fee_payment(uuid, uuid, numeric, date, text, text) to app_user, app_auth;
grant execute on function void_fee_payment(uuid, text) to app_user, app_auth;
grant execute on function guardian_balance(uuid) to app_user, app_auth;
