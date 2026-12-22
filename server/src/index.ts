import { config } from './config.js';
import { getDb, migrate, dbContext } from './db.js';
import { createApp } from './app.js';
import { alertableFiles, importLegacyFiles, markFileAlerted } from './file-store.js';
import { notify } from './notify.js';
import { startDbKeepalive } from './keepalive.js';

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

// فحص إقلاع: ملفات مسجّلة من غير بايتات → لوج + إشعار للمدير
try {
  // مرة واحدة لكل ملف: الملف اللي اتبلّغ عنه بيتعلّم في file_alerts
  const broken = await dbContext.run({ profileId: null, asOwner: true }, () => alertableFiles(db));
  if (broken.length) {
    console.log(`  ⚠️  ${broken.length} ملف محتواه ناقص (التحميل هيرجع 404): ${broken.slice(0, 5).map((b) => b.storage_path).join(', ')}`);
    await dbContext.run({ profileId: null, asOwner: true }, async () => {
      const admins = await db.query<{ id: string }>(`select id from profiles where role = 'admin' and is_active`);
      if (admins.rows.length) {
        await notify(db, admins.rows.map((a) => a.id), {
          type: 'files_broken',
          title: broken.length === 1 ? 'فيه ملف واحد محتواه ناقص'
            : broken.length === 2 ? 'فيه ملفين محتواهم ناقص'
            : `فيه ${broken.length} ملفات محتواها ناقص`,
          body: 'الملف متسجل في القايمة بس بايتاته مش موجودة. ارفعه تاني أو امسحه.',
          link: '/admin/files'
        });
      }
      for (const b of broken) await markFileAlerted(db, b.file_id);
    });
  }
} catch (e) {
  console.log('  تعذّر فحص الملفات الناقصة:', (e as Error).message);
}
if (applied.length) console.log('[قاعدة البيانات] تم تطبيق الترحيلات:', applied.join(', '));

const app = await createApp(db);
app.listen(config.port, () => {
  console.log(`\n  ${config.schoolName}`);
  console.log(`  الخادم يعمل على: http://localhost:${config.port}`);
  console.log(`  قاعدة البيانات: ${config.dbMode}${config.dbMode === 'pglite' ? ` (${config.pgliteDir})` : ''}\n`);
});

// نسخة العرض: استعلام خفيف كل ٩٠ ثانية في ساعات القراءة عشان قاعدة Neon ما تنامش
// (صحيانها بياخد لحد ٤٠ ثانية، وأول واحد يفتح الديمو بيدفع التمن).
if (config.importsDisabled) {
  startDbKeepalive(db);
  console.log('  إبقاء القاعدة صاحية: شغال (٨:٣٠ص–١٠:٠٠م توقيت القاهرة، كل ٩٠ ثانية)');
}

process.on('SIGINT', async () => { await db.close(); process.exit(0); });
process.on('SIGTERM', async () => { await db.close(); process.exit(0); });
