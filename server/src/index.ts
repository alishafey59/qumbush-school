import { config } from './config.js';
import { getDb, migrate } from './db.js';
import { createApp } from './app.js';

const db = await getDb();
const applied = await migrate(db);
if (applied.length) console.log('[قاعدة البيانات] تم تطبيق الترحيلات:', applied.join(', '));

const app = await createApp(db);
app.listen(config.port, () => {
  console.log(`\n  ${config.schoolName}`);
  console.log(`  الخادم يعمل على: http://localhost:${config.port}`);
  console.log(`  قاعدة البيانات: ${config.dbMode}${config.dbMode === 'pglite' ? ` (${config.pgliteDir})` : ''}\n`);
});

process.on('SIGINT', async () => { await db.close(); process.exit(0); });
process.on('SIGTERM', async () => { await db.close(); process.exit(0); });
