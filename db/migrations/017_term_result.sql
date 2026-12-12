-- 017_term_result.sql
-- نتيجة الترم: مكوّنات التقييم تتحدد من المدرسة، لا تُخترع في الكود.
-- المواصفة: «حساب المجموع والنسبة المئوية عندما تكون قواعد التقييم محددة».

create table if not exists subject_components (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references subjects(id) on delete cascade,
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  term_id uuid not null references terms(id) on delete cascade,
  name text not null,
  weight numeric(5,2) not null check (weight > 0 and weight <= 100),
  sort_order smallint not null default 1,
  created_at timestamptz not null default now(),
  unique (subject_id, term_id, name)
);

alter table exams add column if not exists component_id uuid references subject_components(id) on delete set null;
create index if not exists exams_component_idx on exams(component_id);

alter table subject_components enable row level security;

drop policy if exists components_read on subject_components;
create policy components_read on subject_components for select to app_user using (true);
drop policy if exists components_admin on subject_components;
create policy components_admin on subject_components for all to app_user using (is_admin()) with check (is_admin());

grant select on subject_components to app_user;
grant insert, update, delete on subject_components to app_user;
grant select on subject_components to app_auth;

-- عتبات التقدير: قيم مصرية متعارف عليها كافتراضي، والمدرسة تغيّرها من الإعدادات.
insert into settings (key, value) values
  ('grade_excellent', '85'::jsonb),
  ('grade_very_good', '75'::jsonb),
  ('grade_good', '65'::jsonb),
  ('second_round_min', '40'::jsonb)
on conflict (key) do nothing;
