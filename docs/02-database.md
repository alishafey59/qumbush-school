# المرحلة ٢ — قاعدة البيانات والصلاحيات

## الجداول (٢٩)
`academic_years`, `terms`, `profiles`, `sessions`, `login_attempts`, `teachers`, `students`, `student_codes`,
`enrollments`, `classes`, `subjects`, `teacher_assignments`, `guardians`, `guardian_students`,
`exams`, `grades`, `grade_change_requests`, `attendance`, `assignments`, `educational_files`,
`announcements`, `timetable_slots`, `conversations`, `conversation_participants`, `messages`,
`notifications`, `audit_logs`, `settings`, `schema_migrations`.

## قرارات التصميم
- **`enrollments` بدل `students.class_id`**: يحفظ انتقال الطالب بين الفصول والأعوام، مع قيد يضمن تسجيلًا نشطًا واحدًا لكل عام.
- **`student_codes`**: كود واحد فعّال لكل طالب (فهرس جزئي فريد)، والتاريخ محفوظ. إعادة الإصدار تُلغي القديم ولا تمسحه.
- **الدرجات**: القيد `unique(exam_id, student_id)` يمنع التكرار، ومشغّل يرفض أي درجة سالبة أو أكبر من `max_score` — على مستوى قاعدة البيانات، لا الواجهة.
- **الحضور**: `unique(student_id, subject_id, attendance_date, session_no)` يمنع التسجيل المزدوج لنفس الحصة.
- **الجدول**: قيد فريد على `(teacher_id, term_id, day, period)` يمنع تعارض المدرس في حصتين.
- **الملفات**: تُخزَّن خارج قاعدة البيانات، والصف يحمل المسار والحجم والنوع فقط.

## الصلاحيات
- دور `app_user`: كل الجداول، لكن **RLS مفعّلة على ٢٧ جدولًا** و**٦٦ سياسة** تقرر الصفوف.
- دور `app_auth`: أعمدة محددة فقط في `profiles`, `students`, `student_codes`, `sessions`, `login_attempts` — يكفي للدخول ولا يكفي لقراءة درجة واحدة.
- دوال مساعدة (`current_profile_id`, `is_admin`, `teaches_class`, `is_guardian_of` …) بـ `SECURITY DEFINER` ومثبّتة `search_path` لتجنّب تكرار السياسات.

## الفرق عن مسار Supabase
سياسات RLS مكتوبة على `current_setting('app.profile_id')`. في Supabase تُستبدل الدالة الواحدة `current_profile_id()` بـ `auth.uid()` — بقية السياسات كما هي. **هذا المسار غير مُختبَر** لأنه يحتاج مشروعًا وحسابًا.
