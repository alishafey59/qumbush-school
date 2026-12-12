import { getDb, migrate, dbContext } from '../server/src/db.js';

const db = await getDb();
const applied = await migrate(db);
console.log(applied.length ? `تم تطبيق الترحيلات: ${applied.join(', ')}` : 'قاعدة البيانات محدّثة بالفعل، لا توجد ترحيلات جديدة.');
await dbContext.run({ profileId: null, asOwner: true }, async () => {
  const t = await db.query<{ n: number }>(`select count(*)::int as n from information_schema.tables where table_schema='public'`);
  console.log(`عدد الجداول: ${t.rows[0].n}`);
  const p = await db.query<{ n: number }>(`select count(*)::int as n from pg_policies where schemaname='public'`);
  console.log(`عدد سياسات RLS: ${p.rows[0].n}`);
  const rls = await db.query<{ n: number }>(`select count(*)::int as n from pg_tables where schemaname='public' and rowsecurity = true`);
  console.log(`جداول عليها RLS: ${rls.rows[0].n}`);
});
await db.close();
