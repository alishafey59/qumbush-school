/**
 * فحص ما قبل النشرة: الملفات التي بدونها لا تُبنى الحاوية أصلًا،
 * + لا كلمات مرور أو بيانات دخول داخل ما سيُنشر.
 *
 * التشغيل: npm run check:release   (يفشل بكود 1 لو نقص ملف أو وُجد سر)
 * يعمل تلقائيًا قبل `npm run build` عبر prebuild.
 *
 * سبب وجوده: مزامنة النشر شالت Dockerfile و.dockerignore من الشجرة،
 * وفشل أول build على الاستضافة. الفحص ده بيحوّل الغلطة دي من
 * "النشر واقع" إلى "البناء فشل" قبل ما حد يشوفها.
 */
import fs from 'node:fs';
import path from 'node:path';

// ---------- 1) ملفات البنية التحتية ----------
const REQUIRED = [
  ['Dockerfile', 'بناء صورة الإنتاج'],
  ['.dockerignore', 'يمنع دخول node_modules/data/.env إلى الصورة'],
  ['package.json', 'الاعتماديات والأوامر'],
  ['package-lock.json', 'تثبيت نسخ الاعتماديات (npm ci)'],
  ['.env.example', 'قائمة متغيّرات البيئة المطلوبة'],
  ['render.yaml', 'وصف خدمة النشر (يُعاد إنشاء الخدمة منه)'],
  ['db/migrations', 'الترحيلات']
];

const missing = [];
for (const [rel, why] of REQUIRED) {
  if (!fs.existsSync(rel)) { missing.push(`${rel} — ${why}`); continue; }
  if (fs.statSync(rel).isDirectory()) {
    const sql = fs.readdirSync(rel).filter((f) => f.endsWith('.sql'));
    if (!sql.length) missing.push(`${rel} — لا يوجد أي ملف .sql`);
  }
}
// الترحيلات مرقّمة، والرقم المكرر كارثة على قاعدة فيها بيانات
const mig = fs.existsSync('db/migrations') ? fs.readdirSync('db/migrations').filter((f) => f.endsWith('.sql')) : [];
const nums = mig.map((f) => f.slice(0, 3));
const dupes = [...new Set(nums.filter((n, i) => nums.indexOf(n) !== i))];
if (dupes.length) missing.push(`db/migrations — أرقام ترحيل مكررة: ${dupes.join(', ')}`);

if (missing.length) {
  console.error('✗ ملفات ناقصة أو مكسورة في الشجرة — البناء موقوف:');
  for (const m of missing) console.error('  - ' + m);
  console.error('  (لو الملف عند جهة النشر مش عندك، اطلبه حرفيًا ولا تبنِ نسخة من عندك.)');
  process.exit(1);
}

// ---------- 2) لا أسرار داخل ما سيُنشر ----------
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

const credInBundle = fs.existsSync('web/dist') && fs.readdirSync('web/dist').some((f) => f.includes('demo-credentials'));

if (hits.length || credInBundle) {
  console.error('✗ وُجدت بيانات دخول داخل ما سيُنشر:');
  for (const h of hits) console.error('  ' + h);
  if (credInBundle) console.error('  ملف demo-credentials داخل web/dist');
  process.exit(1);
}

console.log(`✓ ملفات النشرة موجودة (${REQUIRED.length} + ${mig.length} ترحيل) ولا كلمات مرور ثابتة ولا بيانات دخول`);
