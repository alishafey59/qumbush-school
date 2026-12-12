-- 003: ربط الدرجات والحضور بالعام الدراسي والترم
-- بدونهما يختلط سجل سبتمبر بسجل يونيو عند أول عام جديد.

alter table grades add column if not exists term_id uuid references terms(id);
alter table grades add column if not exists academic_year_id uuid references academic_years(id);

update grades g
   set term_id = e.term_id
  from exams e
 where e.id = g.exam_id and g.term_id is null;

update grades g
   set academic_year_id = t.academic_year_id
  from terms t
 where t.id = g.term_id and g.academic_year_id is null;

alter table attendance add column if not exists term_id uuid references terms(id);
alter table attendance add column if not exists academic_year_id uuid references academic_years(id);

update attendance a
   set term_id = (select id from terms where is_current limit 1),
       academic_year_id = (select academic_year_id from terms where is_current limit 1)
 where a.term_id is null;

create index if not exists grades_year_idx on grades (academic_year_id, term_id);
create index if not exists attendance_year_idx on attendance (academic_year_id, term_id);
