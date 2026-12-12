# الصلاحيات — جرد آلي وفحص ثابت

**الملف ده متولّد من الفحص، مش مكتوب باليد.** حدّثه بالأمر:
```
npm run check:permissions      # جدول الصلاحيات + فشل البناء على أي عملية بلا سياسة
node scripts/audit-routes.mjs  # جرد مسارات الكتابة وفحص الملكية
```

## الطريقة

1. **سياسات RLS** تُقرأ من `db/migrations/*.sql`: لكل جدول، أنهي عمليات (select/insert/update/delete) ليها سياسة، ولأي دور.
2. **الاستعلامات** تُقرأ من `server/src`: كل نص فيه SQL، وأي جدول وأي عملية بيلمسها.
3. **المقارنة**: أي عملية بيستخدمها الكود على جدول عليه RLS ومفيهوش سياسة للعملية دي = **البناء يفشل**.

الفحص ستاتيكي: بيثبت إن فيه سياسة للعملية، لكن مش بيحدد بأي دور هتشتغل وقت التشغيل. ده اللي بتثبته فحوص `tests/proof.ts` بطلبات HTTP حقيقية بأربعة أدوار.

## جدول الصلاحيات

```
الجدول                        RLS   select  insert  update  delete
academic_years                نعم   ✓       ✓       ✓       ✓
announcements                 نعم   ✓       ✓       ✓       ✓
assignments                   نعم   ✓       ✓       ✓       ✓
attendance                    نعم   ✓       ✓       ✓       —
audit_logs                    نعم   ✓       ✓       —       —
classes                       نعم   ✓       ✓       ✓       ✓
conversation_participants     نعم   ✓       ✓       —       —
conversations                 نعم   ✓       ✓       ✓       —
daily_attendance              نعم   ✓       ✓       ✓       —
educational_files             نعم   ✓       ✓       ✓       ✓
enrollments                   نعم   ✓       ✓       ✓       ✓
exams                         نعم   ✓       ✓       ✓       ✓
grade_change_requests         نعم   ✓       ✓       ✓       —
grades                        نعم   ✓       ✓       ✓       —
guardian_students             نعم   ✓       ✓       ✓       ✓
guardians                     نعم   ✓       ✓       ✓       ✓
messages                      نعم   ✓       ✓       ✓       —
notifications                 نعم   ✓       ✓       ✓       —
pending_notifications         نعم   ✓       ✓       ✓       ✓
profiles                      نعم   ✓       ✓       ✓       —
recovery_requests             نعم   ✓       ✓       ✓       ✓
sessions                      نعم   ✓       ✓       ✓       ✓
settings                      نعم   ✓       ✓       ✓       ✓
student_codes                 نعم   ✓       ✓       ✓       ✓
students                      نعم   ✓       ✓       ✓       ✓
subject_components            نعم   ✓       ✓       ✓       ✓
subjects                      نعم   ✓       ✓       ✓       ✓
teacher_assignments           نعم   ✓       ✓       ✓       ✓
teachers                      نعم   ✓       ✓       ✓       ✓
terms                         نعم   ✓       ✓       ✓       ✓
throttle_counters             نعم   ✓       ✓       ✓       ✓
timetable_slots               نعم   ✓       ✓       ✓       ✓

```

## ثقبان اتكشفا بالفحص ده واتقفلوا

| الثقب | الأثر | الإصلاح |
| --- | --- | --- |
| `grade_change_requests` بلا سياسة **تحديث** | المدير ما كانش يقدر يقرأ الطلب أصلًا: `SELECT ... FOR UPDATE` بيرجع صفر صفوف بلا خطأ | `025_grade_change_decisions.sql` |
| `messages` و`conversations` بلا سياسة **تحديث** | تعليم الرسالة كمقروءة وترتيب المحادثات كانوا **صفر صفوف بلا خطأ** — العدّاد بيفضل ثابت للأبد | `026_message_read_state.sql` |

## مسارات الكتابة

```
مسارات كتابة: 49 — بفحص صلاحية: 48 — بلا فحص: 1
✓ POST /students/:id/reveal-code  [admin.ts:158] requireRole
✓ POST /students/:id/reissue-code  [admin.ts:297] requireRole
```

المسار الوحيد بلا فحص صلاحية هو `POST /api/recovery/request`، **بالتصميم**: مستخدم مش قادر يدخل بيطلب استعادة. محمي بحدّين (لكل بيان + لكل IP) وبيرجّع رسالة واحدة بلا أي بيانات.
