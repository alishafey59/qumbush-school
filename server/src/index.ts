import { config } from './config.js';
import { getDb, migrate, dbContext } from './db.js';
import { createApp } from './app.js';
import { importLegacyFiles } from './file-store.js';

const db = await getDb();
const applied = await migrate(db);

// ملفات المدرسة بقت في الداتابيز؛ اللي اتخزن على القرص قبل كده بيتنقل هنا مرة واحدة
try {
  // بدور المالك صراحةً: الاستيراد بيقرا ملفات كل الفصول، مش اللي المستخدم شايفه
  const moved = await dbContext.run({ profileId: null, asOwner: true }, () => importLegacyFiles(db));
  if (moved.imported || moved.missing) {
    console.log(`  ملفات اتنقلت للداتابيز: ${moved.imported}${moved.missing ? ` (${moved.missing} مفقودة على القرص)` : ''}`);
  }
} catch (e) {
  console.log('  تعذّر نقل ملفات القرص القديمة:', (e as Error).message);
}
if (applied.length) console.log('[قاعدة البيانات] تم تطبيق الترحيلات:', applied.join(', '));

const app = await createApp(db);
app.listen(config.port, () => {
  console.log(`\n  ${config.schoolName}`);
  console.log(`  الخادم يعمل على: http://localhost:${config.port}`);
  console.log(`  قاعدة البيانات: ${config.dbMode}${config.dbMode === 'pglite' ? ` (${config.pgliteDir})` : ''}\n`);
});

process.on('SIGINT', async () => { await db.close(); process.exit(0); });
process.on('SIGTERM', async () => { await db.close(); process.exit(0); });
