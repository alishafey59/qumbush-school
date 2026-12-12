-- 031_blob_rls.sql
-- **ثغرة حقيقية اتثبتت بمخرج**: طالب من فصل ٣/١ قرا بايتات ملف تبع فصل ١/١،
-- ومن غير جلسة كمان. السبب إن `file_blob` كانت SECURITY DEFINER بلا أي فحص
-- جوّاها — يعني الحماية كلها كانت في الجافاسكريبت، وده ممنوع: الحد في الداتابيز.
--
-- الإصلاح: الدالة بقت invoker عادية، وRLS هي اللي تحكم عن طريق سياسة بتورّث
-- صلاحية الملف نفسه من educational_files. ونفس المبدأ في التخزين.
-- (كل الدوال اللي بتاخد معرّف وبتثق في اللي بينادي عليها اتفحصت في نفس الترحيل.)

-- ---------- قراءة بايتات الملف ----------
drop policy if exists file_blobs_read on file_blobs;
create policy file_blobs_read on file_blobs for select to app_user using (
  exists (select 1 from educational_files f where f.id = file_blobs.file_id)
);

create or replace function file_blob(p_file uuid) returns bytea
  language sql stable
  as $$ select data from file_blobs where file_id = p_file $$;

-- ---------- تخزين/استبدال البايتات ----------
-- صاحب الملف أو المدير بس. مدرس تاني مايستبدلش محتوى ملف مش بتاعه.
drop policy if exists file_blobs_insert on file_blobs;
create policy file_blobs_insert on file_blobs for insert to app_user with check (
  exists (select 1 from educational_files f
           where f.id = file_blobs.file_id and (is_admin() or f.uploaded_by = current_profile_id()))
);

drop policy if exists file_blobs_update on file_blobs;
create policy file_blobs_update on file_blobs for update to app_user
  using (exists (select 1 from educational_files f
                  where f.id = file_blobs.file_id and (is_admin() or f.uploaded_by = current_profile_id())))
  with check (exists (select 1 from educational_files f
                       where f.id = file_blobs.file_id and (is_admin() or f.uploaded_by = current_profile_id())));

create or replace function store_file_blob(p_file uuid, p_data bytea, p_sha text default null) returns void
  language plpgsql
as $$
begin
  insert into file_blobs (file_id, data, byte_size, sha256)
  values (p_file, p_data, length(p_data), p_sha)
  on conflict (file_id) do update
    set data = excluded.data, byte_size = excluded.byte_size, sha256 = excluded.sha256;
end $$;

-- ---------- دوال مساعدة بتاخد معرّف فصل ----------
-- نفس الفكرة: أي دالة بتاخد معرّف من برّه لازم تتحقق من حق اللي بينادي عليها.
create or replace function covers_class(cid uuid, d date default null) returns boolean
  language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (
         select 1 from lesson_coverages lc
          where lc.substitute_teacher_id = current_teacher_id()
            and lc.class_id = cid and lc.status = 'assigned'
            and lc.lesson_date = coalesce(d, (now() at time zone 'Africa/Cairo')::date)
       ) $$;

create or replace function class_active_students(cid uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp
  as $$
    select case
      when is_admin() or teaches_class(cid) or covers_class(cid) then
        (select count(*)::int from enrollments e join students s on s.id = e.student_id
          where e.class_id = cid and e.status = 'active' and s.status = 'active')
      else 0
    end
  $$;

create or replace function class_enrollments(cid uuid)
  returns table (student_id uuid)
  language sql stable security definer set search_path = public, pg_temp
  as $$
    select e.student_id
      from enrollments e join students s on s.id = e.student_id
     where (is_admin() or teaches_class(cid) or covers_class(cid))
       and e.class_id = cid and e.status = 'active' and s.status = 'active'
  $$;

-- قايمة الملفات اللي لسه من غير بايتات: invoker، فترجع اللي المستخدم شايفه بس.
-- الاستيراد عند الإقلاع بيشتغل بدور المالك فيشوف الكل.
create or replace function files_missing_blob() returns table (file_id uuid, storage_path text)
  language sql stable
  as $$ select f.id, f.storage_path from educational_files f
          where not exists (select 1 from file_blobs b where b.file_id = f.id) $$;

grant select, insert, update on file_blobs to app_user;
grant execute on function file_blob(uuid) to app_user;
grant execute on function store_file_blob(uuid, bytea, text) to app_user;
grant execute on function files_missing_blob() to app_user;
grant execute on function covers_class(uuid, date) to app_user;
grant execute on function class_active_students(uuid) to app_user;
grant execute on function class_enrollments(uuid) to app_user;
