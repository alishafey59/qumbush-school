import { useAuth } from './auth';
import { useFetch } from './useFetch';

export interface Option { id: string; name: string; classId?: string | null }

/** خيارات الفصول والمواد بحسب دور المستخدم: المدير يرى الكل، المدرس يرى إسناده فقط. */
export function useSchoolOptions() {
  const { user } = useAuth();
  const admin = useFetch<{ classes: { id: string; name: string }[]; subjects: { id: string; name: string }[] }>(
    user?.role === 'admin' ? '/admin/classes' : null
  );
  const teacher = useFetch<{ assignments: { class_id: string; class_name: string; subject_id: string; subject_name: string }[] }>(
    user?.role === 'teacher' ? '/teacher/subjects' : null
  );

  if (user?.role === 'admin') {
    const classes = admin.data?.classes ?? [];
    const subjects = admin.data?.subjects ?? [];
    return {
      loading: admin.loading,
      classes,
      subjects,
      subjectsFor: () => subjects,
      reload: admin.reload
    };
  }

  const asg = teacher.data?.assignments ?? [];
  const classMap = new Map<string, string>();
  for (const a of asg) classMap.set(a.class_id, a.class_name);
  const classes = [...classMap].map(([id, name]) => ({ id, name }));
  const subjects = [...new Map(asg.map((a) => [a.subject_id, a.subject_name])).entries()].map(([id, name]) => ({ id, name }));
  return {
    loading: teacher.loading,
    classes,
    subjects,
    // المدرس لا يرى إلا المواد المسندة له في الفصل المختار
    subjectsFor: (classId?: string) =>
      [...new Map(asg.filter((a) => !classId || a.class_id === classId).map((a) => [a.subject_id, a.subject_name])).entries()]
        .map(([id, name]) => ({ id, name })),
    reload: teacher.reload
  };
}
