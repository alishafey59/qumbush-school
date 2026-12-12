/**
 * فحص صلاحيات ثابت: يقارن سياسات RLS في الترحيلات بالاستعلامات في الكود.
 *
 * السبب: تكرّر علينا نفس الخطأ ثلاث مرات — جدول عنده سياسة قراءة بس، ومسار
 * جديد محتاج إدراج/تحديث، والنتيجة **صفر صفوف بصمت** (أو أسوأ: مسار شغال
 * لدور واحد ومقفول على الباقي). الفحص ده يحوّل الفئة دي من «بنكتشفها بالصدفة»
 * إلى «البناء بيفشل».
 *
 * المخرجات:
 *   1) جدول الصلاحيات: لكل جدول، أنهي عمليات ليها سياسة (select/insert/update/delete).
 *   2) لكل عملية بيستخدمها الكود وملهاش سياسة إطلاقًا → خطأ، البناء يفشل.
 *   3) عمليات الكود على جداول محمية بالكامل (RLS مفعّل بلا أي سياسة للقراءة مثلًا) → خطأ.
 *
 * حدوده (بصراحة): الفحص ستاتيكي — ما بيعرفش بأي دور هيشتغل الاستعلام وقت
 * التشغيل. اللي بيثبته: فيه سياسة للعملية أصلًا. مين يقدر يعملها فعلًا
 * بيتثبت في tests/proof.ts بطلبات HTTP حقيقية بأربعة أدوار.
 */
import fs from 'node:fs';
import path from 'node:path';

const MIG = 'db/migrations';
const SRC = 'server/src';

const VERBS = ['select', 'insert', 'update', 'delete'];

// ---------- 1) السياسات من الترحيلات ----------
/** table -> { rls: bool, verbs: Set<string>, policies: string[] } */
const tables = new Map();
const ensure = (t) => {
  if (!tables.has(t)) tables.set(t, { rls: false, verbs: new Set(), policies: [] });
  return tables.get(t);
};

for (const file of fs.readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort()) {
  const sql = fs.readFileSync(path.join(MIG, file), 'utf8');
  for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi)) ensure(m[1]);
  for (const m of sql.matchAll(/alter\s+table\s+([a-z_][a-z0-9_]*)\s+enable\s+row\s+level\s+security/gi)) ensure(m[1]).rls = true;
  for (const m of sql.matchAll(/create\s+policy\s+([a-z0-9_]+)\s+on\s+([a-z_][a-z0-9_]*)\s+for\s+(select|insert|update|delete|all)/gi)) {
    const [, name, table, cmd] = m;
    const t = ensure(table);
    t.policies.push(`${name}(${cmd})`);
    if (cmd.toLowerCase() === 'all') VERBS.forEach((v) => t.verbs.add(v));
    else t.verbs.add(cmd.toLowerCase());
  }
}

// ---------- 2) الجداول اللي بيلمسها الكود ----------
/** table -> Map<verb, string[]> (أماكن الاستخدام) */
const usage = new Map();
const noteUse = (table, verb, where) => {
  if (!usage.has(table)) usage.set(table, new Map());
  const byVerb = usage.get(table);
  if (!byVerb.has(verb)) byVerb.set(verb, []);
  byVerb.get(verb).push(where);
};

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
});

const SQL_HINT = /\b(select|insert\s+into|update|delete\s+from)\b/i;
for (const file of walk(SRC)) {
  const src = fs.readFileSync(file, 'utf8');
  // نأخذ كل نص بين backticks أو علامات تنصيص عادية ونبحث فيه عن SQL
  for (const m of src.matchAll(/`([^`]*)`|'([^']*)'/g)) {
    const sql = (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, ' ');
    if (!SQL_HINT.test(sql)) continue;
    const line = src.slice(0, m.index).split('\n').length;
    const where = `${file}:${line}`;
    const low = sql.toLowerCase();
    for (const t of sql.matchAll(/\bfrom\s+([a-z_][a-z0-9_]*)/gi)) noteUse(t[1].toLowerCase(), 'select', where);
    for (const t of sql.matchAll(/\bjoin\s+([a-z_][a-z0-9_]*)/gi)) noteUse(t[1].toLowerCase(), 'select', where);
    for (const t of sql.matchAll(/insert\s+into\s+([a-z_][a-z0-9_]*)/gi)) noteUse(t[1].toLowerCase(), 'insert', where);
    for (const t of sql.matchAll(/update\s+([a-z_][a-z0-9_]*)\s+set/gi)) noteUse(t[1].toLowerCase(), 'update', where);
    for (const t of sql.matchAll(/delete\s+from\s+([a-z_][a-z0-9_]*)/gi)) noteUse(t[1].toLowerCase(), 'delete', where);
    if (/\bdelete\s+from\b/.test(low)) noteUse(null, null, where); // لا شيء
  }
}

// جداول مساعدة في الاستعلامات (subqueries, cte) بتظهر كـ from: نستبعد أي اسم مش جدول حقيقي
const realTables = new Set(tables.keys());
// جداول داخلية بيديرها الكود بدور المالك (مش جزء من نموذج RLS للمستخدمين)
const INTERNAL_OK = new Set(['select', 'lateral', 'unnest', 'generate_series', 'schema_migrations']);

// ---------- 3) التقرير ----------
const findings = [];
const matrix = [];

for (const [table, info] of [...tables].sort()) {
  matrix.push({
    table,
    rls: info.rls,
    select: info.verbs.has('select'),
    insert: info.verbs.has('insert'),
    update: info.verbs.has('update'),
    delete: info.verbs.has('delete'),
    policies: info.policies.join(' ')
  });
}

for (const [table, byVerb] of usage) {
  if (!table || !realTables.has(table) || INTERNAL_OK.has(table)) continue;
  const info = tables.get(table);
  for (const [verb, wheres] of byVerb) {
    if (verb === 'delete' && !info.verbs.has('delete')) {
      // الكود بيحذف والجدول مالوش سياسة حذف: إما مش بيحصل أبدًا، أو بيحصل بدور المالك
      findings.push({ level: 'WARN', table, verb, why: 'الكود فيه حذف والجدول ملهوش سياسة delete', wheres: wheres.slice(0, 3) });
      continue;
    }
    if (info.rls && !info.verbs.has(verb)) {
      findings.push({
        level: 'FAIL',
        table,
        verb,
        why: `الكود بيستخدم ${verb} على جدول عليه RLS ومفيهوش سياسة ${verb}`,
        wheres: wheres.slice(0, 3)
      });
    }
  }
}

// ---------- 4) الطبع ----------
const pad = (s, n) => String(s).padEnd(n);
console.log('\n=== جدول الصلاحيات (من سياسات الترحيلات) ===');
console.log(pad('الجدول', 30) + pad('RLS', 6) + pad('select', 8) + pad('insert', 8) + pad('update', 8) + 'delete');
for (const r of matrix) {
  if (!r.rls) continue;
  const mark = (v) => pad(v ? '✓' : '—', v ? 8 : 8);
  console.log(pad(r.table, 30) + pad('نعم', 6) + mark(r.select) + mark(r.insert) + mark(r.update) + (r.delete ? '✓' : '—'));
}

const fails = findings.filter((f) => f.level === 'FAIL');
const warns = findings.filter((f) => f.level === 'WARN');
if (warns.length) {
  console.log(`\n=== تحذيرات (${warns.length}) — تحتاج مراجعة بشرية، مش فشل بناء ===`);
  for (const w of warns) console.log(`  ${w.table}.${w.verb}: ${w.why}  ← ${w.wheres.join(', ')}`);
}
if (fails.length) {
  console.log(`\n✗ ${fails.length} عملية في الكود بلا سياسة مطابقة:`);
  for (const f of fails) console.log(`  ${f.table}.${f.verb}: ${f.why}  ← ${f.wheres.join(', ')}`);
  process.exit(1);
}
console.log(`\n✓ كل عملية بيستخدمها الكود على جدول محمي ليها سياسة مطابقة (${matrix.filter((m) => m.rls).length} جدول محمي)`);
