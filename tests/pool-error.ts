/**
 * فحص انحدار: اتصال قاعدة بيانات بيتقفل من برّه ما بيوقفش العملية.
 *
 * اللي حصل فعلًا في الإنتاج والديمو: Neon بيقفل الاتصالات الخاملة لما الكومبيوت
 * بتاعها تنام، و`pg` بيطلّع `error` على الـpool. من غير `pool.on('error')` في
 * `server/src/db.ts` بيعتبره Node حدث غير مُعالَج و**يوقف العملية كلها**.
 *
 * الفحص ده مش محتاج PostgreSQL حقيقي: بيقوم بسيرفر وهمي بيتكلم بروتوكول pg
 * البسيط، بيرد على `select 1`، وبعدها بيقفل السوكيت من ناحيته — بالظبط زي
 * «terminating connection due to administrator command».
 *
 * النتيجة المتوقعة: العملية تفضل عايشة، والـpool يجيب اتصال جديد ويخدم تاني.
 * لو الهاندلر اتشال من db.ts، العملية هتموت هنا وهنشوف فشل.
 *
 * التشغيل المباشر: npx tsx tests/pool-error.ts
 */
import net from 'node:net';

const log = (s: string) => console.log(s);

function int32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n, 0);
  return b;
}
function int16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n, 0);
  return b;
}
function msg(type: string, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from(type, 'ascii'), int32(body.length + 4), body]);
}
function cstr(s: string): Buffer {
  return Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
}

/** بيرد على «select 1» برد صحيح: RowDescription + DataRow + CommandComplete + ReadyForQuery */
function answerSelectOne(): Buffer[] {
  const field = Buffer.concat([
    cstr('?column?'), int32(0), int16(0), int32(23), int16(4), int32(-1), int16(0)
  ]);
  const rowDesc = msg('T', Buffer.concat([int16(1), field]));
  const dataRow = msg('D', Buffer.concat([int16(1), int32(1), Buffer.from('1', 'ascii')]));
  const done = msg('C', cstr('SELECT 1'));
  const ready = msg('Z', Buffer.from('I', 'ascii'));
  return [rowDesc, dataRow, done, ready];
}

const sockets = new Set<net.Socket>();
let connections = 0;

const server = net.createServer((sock) => {
  connections++;
  sockets.add(sock);
  let buffered = Buffer.alloc(0);
  let startupDone = false;

  sock.on('error', () => { /* العميل بيقفل السوكيت — متوقع */ });
  sock.on('close', () => sockets.delete(sock));

  sock.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 5) {
      if (!startupDone) {
        // StartupMessage: مفيش نوع، أول ٤ بايت الطول (شاملة نفسها)
        const len = buffered.readInt32BE(0);
        if (len < 8 || buffered.length < len) return;
        buffered = buffered.subarray(len);
        startupDone = true;
        sock.write(msg('R', int32(0)));                                  // AuthenticationOk
        sock.write(msg('S', Buffer.concat([cstr('server_version'), cstr('18.0')])));
        sock.write(msg('S', Buffer.concat([cstr('client_encoding'), cstr('UTF8')])));
        sock.write(msg('S', Buffer.concat([cstr('standard_conforming_strings'), cstr('on')])));
        sock.write(msg('K', Buffer.concat([int32(1234), int32(5678)])));  // BackendKeyData
        sock.write(msg('Z', Buffer.from('I', 'ascii')));                  // ReadyForQuery
        continue;
      }
      // رسالة عادية: بايت نوع + طول (شامل الطول نفسه، مش شامل النوع)
      const len = buffered.readInt32BE(1);
      if (len < 4 || buffered.length < len + 1) return;
      const type = String.fromCharCode(buffered[0]);
      buffered = buffered.subarray(len + 1);

      if (type === 'Q') {
        for (const out of answerSelectOne()) sock.write(out);
      } else if (type === 'X') {
        sock.end();
      }
      // أي رسالة تانية: بنتجاهلها
    }
  });
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as net.AddressInfo).port;

// حاجز أمان: الفحص ما يعلّقش أبدًا — لو عدّى ٢٠ ثانية يبقى فشل
const watchdog = setTimeout(() => {
  log('FAIL  الفحص علّق أكتر من ٢٠ ثانية');
  process.exit(1);
}, 20000);
watchdog.unref?.();

// إعدادات التطبيق لازم تتظبط قبل تحميل db.ts (config بيقرأ البيئة وقت الاستيراد)
process.env.DB_MODE = 'postgres';
process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/test`;
process.env.DATABASE_SSL = 'false';

let failed = false;
const fail = (why: string) => { failed = true; log(`FAIL  ${why}`); };

// لو العملية وقعت بسبب unhandled 'error' هنشوف السطر ده قبل الخروج
process.on('uncaughtException', (e: Error) => {
  log(`FAIL  العملية وقعت على استثناء غير مُعالَج: ${e?.message}`);
  process.exit(1);
});

const { getDb } = await import('../server/src/db.js');
const db = await getDb();

const firstVal = async (q: string) => {
  const r = await db.query(q);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  return row ? Number(Object.values(row)[0]) : NaN;
};
const first = await firstVal('select 1');
if (first !== 1) fail('أول استعلام مرجّعش ١ — السيرفر الوهمي مش شغال صح');
else log('PASS  الـpool فتح اتصال وخدم استعلام عادي');

const before = connections;
// «terminating connection due to administrator command»: بنقفل السوكيت من ناحية السيرفر
for (const s of sockets) s.destroy();
log(`PASS  قفلنا ${sockets.size} اتصال خامل من ناحية السيرفر (connections=${before})`);

await new Promise((r) => setTimeout(r, 600));

// لو العملية عايشة لحد هنا، الهاندلر شغال. دلوقتي لازم الـpool يجيب اتصال جديد ويخدم
try {
  const second = await firstVal('select 1');
  if (second === 1) log('PASS  الطلب اللي بعد قفل الاتصال رجع ١ — الـpool جاب اتصال جديد');
  else fail('الطلب التاني رجع من غير نتيجة');
} catch (e: any) {
  fail(`الطلب التاني فشل: ${e?.message ?? e}`);
}

await new Promise((r) => setTimeout(r, 200));
if (failed) { log('FAILED: فحص انحدار اتصال قاعدة البيانات'); process.exit(1); }
log('PASS  العملية عايشة بعد قفل الاتصال — الهاندلر موجود');
await db.close().catch(() => {});
server.close();
process.exit(0);
