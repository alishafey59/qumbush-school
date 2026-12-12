/**
 * إنشاء أول حساب مدير بطريقة آمنة.
 * لا توجد كلمة مرور افتراضية: إن لم تضع ADMIN_PASSWORD تُولَّد كلمة مرور عشوائية
 * وتُطبع مرة واحدة فقط، ويُطلب تغييرها عند أول دخول.
 */
import { randomBytes } from 'node:crypto';
import { getDb, dbContext } from '../server/src/db.js';
import { hashSecret } from '../server/src/password.js';
import { logAudit } from '../server/src/audit.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const username = (arg('username') ?? process.env.ADMIN_USERNAME ?? 'admin').trim();
const fullName = (arg('name') ?? process.env.ADMIN_NAME ?? 'مدير المدرسة').trim();
const envPassword = process.env.ADMIN_PASSWORD;
const generated = !envPassword;
const password = envPassword ?? randomBytes(12).toString('base64url');

const db = await getDb();
await dbContext.run({ profileId: null, asOwner: true }, async () => {
  const exists = await db.query('select id from profiles where lower(username) = lower($1)', [username]);
  if (exists.rows.length) {
    console.error(`اسم المستخدم "${username}" موجود بالفعل. اختر اسمًا آخر أو حدّث كلمة المرور من داخل النظام.`);
    process.exit(1);
  }
  const ins = await db.query(
    `insert into profiles (role, full_name, username, password_hash, must_change_password)
     values ('admin', $1, $2, $3, $4) returning id`,
    [fullName, username, hashSecret(password), generated]
  );
  await logAudit(db, { actorId: ins.rows[0].id, actorRole: 'admin', action: 'admin.bootstrapped', entityType: 'profile', entityId: ins.rows[0].id });
  console.log('\n✅ تم إنشاء حساب المدير.');
  console.log(`   اسم المستخدم: ${username}`);
  if (generated) {
    console.log(`   كلمة المرور:  ${password}`);
    console.log('   ⚠️  هذه الكلمة تظهر مرة واحدة فقط. احفظها الآن، وستُطلب منك تغييرها عند أول دخول.\n');
  } else {
    console.log('   كلمة المرور:  (التي وضعتها في ADMIN_PASSWORD)\n');
  }
});
await db.close();
