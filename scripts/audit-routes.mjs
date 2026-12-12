/**
 * جرد مسارات الكتابة: لكل مسار POST/PUT/PATCH/DELETE، هل فيه فحص ملكية/صلاحية؟
 * المسار اللي بياخد معرّف من المستخدم ولازم يتأكد إن الصف بتاعه هو.
 * (فحص ستاتيكي مساعد — الإثبات النهائي في tests/proof.ts بطلبات حقيقية)
 */
import fs from 'node:fs';
import path from 'node:path';

const GUARDS = [
  'requireRole', 'requireAuth', 'isGuardianOf', 'teacherCanAccessClass', 'teacherCanAccessClassSubject',
  'canMessage', 'assertExamAccess', 'guardianChildren', 'is_conversation_member', 'requireAdmin'
];

const dir = 'server/src/routes';
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).sort();
const rows = [];

for (const file of files) {
  const src = fs.readFileSync(path.join(dir, file), 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const m = line.match(/r\.(get|post|put|patch|delete)\(\s*'([^']+)'/);
    if (!m) return;
    const [, method, route] = m;
    if (method === 'get') return; // الكتابة بس
    const body = lines.slice(i, i + 25).join('\n');
    const guard = GUARDS.find((g) => body.includes(g)) ?? null;
    const takesId = /:(id|gradeId|examId|studentId|conversationId|classId)\b/.test(route);
    rows.push({ file, line: i + 1, method: method.toUpperCase(), route, guard, takesId });
  });
}

const unguarded = rows.filter((r) => !r.guard);
console.log(`مسارات كتابة: ${rows.length} — بفحص صلاحية: ${rows.length - unguarded.length} — بلا فحص: ${unguarded.length}`);
for (const r of rows.filter((x) => x.takesId)) {
  console.log(`${r.guard ? '✓' : '✗'} ${r.method} ${r.route}  [${r.file}:${r.line}] ${r.guard ?? 'بلا فحص'}`);
}
if (unguarded.length) {
  console.log('\nبلا فحص (تحتاج مراجعة):');
  for (const r of unguarded) console.log(`  ${r.method} ${r.route}  [${r.file}:${r.line}]`);
}
