/**
 * فحص ما قبل النشر: لا كلمات مرور أو بيانات دخول داخل الحزمة أو الكود المصدري.
 * التشغيل: npm run check:secrets   (يفشل بكود 1 لو لقى أي مطابقة)
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOTS = ['web/dist', 'web/src', 'server/src', 'scripts', 'db', 'README.md', 'docs'];
const BAD = [
  /Qumbush@\d{4}/, /Teach@\d{4}/, /Guard@\d{4}/,
  /admin\s*\/\s*\S+@\S+/, /كلمة المرور[^\n]{0,20}@\d{4}/
];
const hits = [];
const walk = (p) => {
  if (!fs.existsSync(p)) return;
  const st = fs.statSync(p);
  if (st.isDirectory()) { for (const f of fs.readdirSync(p)) walk(path.join(p, f)); return; }
  if (!/\.(js|mjs|ts|tsx|css|html|md|json|sql)$/.test(p)) return;
  const text = fs.readFileSync(p, 'utf8');
  for (const re of BAD) {
    const m = text.match(re);
    if (m) hits.push(`${p}: ${m[0]}`);
  }
};
for (const r of ROOTS) walk(r);

// ملف البيانات التجريبية لا يُنشر
const credInBundle = fs.existsSync('web/dist') && fs.readdirSync('web/dist').some((f) => f.includes('demo-credentials'));

if (hits.length || credInBundle) {
  console.error('✗ وُجدت بيانات دخول داخل ما سيُنشر:');
  for (const h of hits) console.error('  ' + h);
  if (credInBundle) console.error('  ملف demo-credentials داخل web/dist');
  process.exit(1);
}
console.log('✓ لا كلمات مرور ثابتة ولا ملف بيانات دخول في الكود أو الحزمة');
