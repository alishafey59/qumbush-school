import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { config } from './config.js';

export type Row = Record<string, any>;
export type QueryResult<T = Row> = { rows: T[]; rowCount: number };

/**
 * سياق الطلب لقاعدة البيانات.
 * profileId يُمرَّر إلى PostgreSQL عبر set_config('app.profile_id')، وكل الاستعلامات
 * تعمل بدور app_user المحدود، فتُطبَّق سياسات RLS على مستوى قاعدة البيانات نفسها.
 */
export interface DbContext {
  profileId: string | null;
  inTx?: boolean;
  /** للترحيلات والسكربتات الإدارية فقط: يعمل بدور مالك الجداول. لا يُستخدم في مسارات الطلبات. */
  asOwner?: boolean;
}
export const dbContext = new AsyncLocalStorage<DbContext>();

export interface Db {
  dialect: 'pglite' | 'postgres';
  query<T = Row>(sql: string, params?: any[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const AUTH_ROLE = 'app_auth';
const USER_ROLE = 'app_user';

function normalise(res: any): QueryResult {
  const rows = (res.rows ?? []) as any[];
  const rowCount = typeof res.affectedRows === 'number' && res.affectedRows > 0 ? res.affectedRows : rows.length;
  return { rows, rowCount };
}

function pgliteAdapter(client: PGlite): Db {
  const lock: { chain: Promise<unknown> } = { chain: Promise.resolve() };
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = lock.chain.then(fn, fn);
    lock.chain = run.then(() => undefined, () => undefined);
    return run;
  };

  const applyContext = async (profileId: string | null, asOwner?: boolean) => {
    // علامة صريحة للمالك: «مفيش مستخدم» ما تعنيش «مالك». من غير العلامة دي أي
    // استعلام بلا سياق كان بيعدّي كأنه مالك، وده نفس شكل ثغرة file_blob.
    if (asOwner) {
      await client.query(`select set_config('app.owner', '1', true)`);
      return;
    }
    if (profileId) {
      await client.exec(`set local role ${USER_ROLE}`);
      await client.query(`select set_config('app.profile_id', $1, true)`, [profileId]);
    } else {
      await client.exec(`set local role ${AUTH_ROLE}`);
    }
  };

  const db: Db = {
    dialect: 'pglite',
    async query<T = Row>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const ctx = dbContext.getStore();
      if (ctx?.inTx) {
        // داخل معاملة مفتوحة بالفعل: السياق مضبوط مسبقًا
        return normalise(await client.query(sql, params)) as QueryResult<T>;
      }
      return withLock(async () => {
        await client.exec('begin');
        try {
          await applyContext(ctx?.profileId ?? null, ctx?.asOwner);
          const out = normalise(await client.query(sql, params)) as QueryResult<T>;
          await client.exec('commit');
          return out;
        } catch (e) {
          try { await client.exec('rollback'); } catch { /* ignore */ }
          throw e;
        }
      });
    },
    async exec(sql) {
      const ctx = dbContext.getStore();
      if (ctx?.inTx) { await client.exec(sql); return; }
      await withLock(async () => {
        await client.exec('begin');
        try {
          await applyContext(ctx?.profileId ?? null, ctx?.asOwner);
          await client.exec(sql);
          await client.exec('commit');
        } catch (e) {
          try { await client.exec('rollback'); } catch { /* ignore */ }
          throw e;
        }
      });
    },
    async tx(fn) {
      // تنبيه: لازم يُنادى داخل dbContext.run(...). من غير سياق، ctx بيبقى
      // undefined فما بيتعلّمش inTx، والاستعلامات الداخلية تدخل طابور القفل
      // نفسه وتعلّق للأبد. أي كود جديد يستخدم db.tx يلفّه في dbContext.run.
      const ctx = dbContext.getStore();
      return withLock(async () => {
        await client.exec('begin');
        try {
          await applyContext(ctx?.profileId ?? null, ctx?.asOwner);
          if (ctx) ctx.inTx = true;
          const out = await fn(db);
          if (ctx) ctx.inTx = false;
          await client.exec('commit');
          return out;
        } catch (e) {
          if (ctx) ctx.inTx = false;
          try { await client.exec('rollback'); } catch { /* ignore */ }
          throw e;
        }
      });
    },
    async close() { await client.close(); }
  };
  return db;
}

function makeClientDb(client: pg.PoolClient): Db {
  const d: Db = {
    dialect: 'postgres',
    async query<T = Row>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      return normalise(await client.query(sql, params as any[])) as QueryResult<T>;
    },
    async exec(sql) { await client.query(sql); },
    tx: (fn) => fn(d),
    close: async () => undefined
  };
  return d;
}

function pgAdapter(pool: pg.Pool): Db {
  const applyContext = async (client: pg.PoolClient, profileId: string | null, asOwner?: boolean) => {
    if (asOwner) {
      await client.query(`select set_config('app.owner', '1', true)`);
      return;
    }
    if (profileId) {
      await client.query(`set local role ${USER_ROLE}`);
      await client.query(`select set_config('app.profile_id', $1, true)`, [profileId]);
    } else {
      await client.query(`set local role ${AUTH_ROLE}`);
    }
  };

  const db: Db = {
    dialect: 'postgres',
    async query<T = Row>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const ctx = dbContext.getStore();
      const client = await pool.connect();
      try {
        await client.query('begin');
        await applyContext(client, ctx?.profileId ?? null, ctx?.asOwner);
        const out = normalise(await client.query(sql, params as any[])) as QueryResult<T>;
        await client.query('commit');
        return out;
      } catch (e) {
        try { await client.query('rollback'); } catch { /* ignore */ }
        throw e;
      } finally {
        client.release();
      }
    },
    async exec(sql) {
      const client = await pool.connect();
      try { await client.query(sql); } finally { client.release(); }
    },
    async tx(fn) {
      // تنبيه: لازم يُنادى داخل dbContext.run(...). من غير سياق، ctx بيبقى
      // undefined فما بيتعلّمش inTx، والاستعلامات الداخلية تدخل طابور القفل
      // نفسه وتعلّق للأبد. أي كود جديد يستخدم db.tx يلفّه في dbContext.run.
      const ctx = dbContext.getStore();
      const client = await pool.connect();
      try {
        await client.query('begin');
        await applyContext(client, ctx?.profileId ?? null, ctx?.asOwner);
        if (ctx) ctx.inTx = true;
        const inner = makeClientDb(client);
        const out = await fn(inner);
        if (ctx) ctx.inTx = false;
        await client.query('commit');
        return out;
      } catch (e) {
        if (ctx) ctx.inTx = false;
        try { await client.query('rollback'); } catch { /* ignore */ }
        throw e;
      } finally {
        client.release();
      }
    },
    async close() { await pool.end(); }
  };
  return db;
}

let singleton: Db | null = null;

export async function getDb(): Promise<Db> {
  if (singleton) return singleton;
  if (config.dbMode === 'postgres') {
    if (!config.databaseUrl) throw new Error('DB_MODE=postgres لكن DATABASE_URL غير موجود في .env');
    const pool = new pg.Pool({
      connectionString: config.databaseUrl,
      ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
      max: 10
    });
    // Neon بيقفل الاتصالات الخاملة لما الكومبيوت بتاعها ينام، و`pg` بيطلّع الحدث
    // ده على الـpool. من غير الهاندلر ده Node بيعتبره unhandled 'error' وبيوقف
    // العملية كلها (ده كان سبب وقوع الخدمة كل نص ساعة تقريبًا).
    // بنسجّل وخلاص: الـpool بيشيل العميل الميت ويجيب واحد جديد في الطلب اللي بعده.
    pool.on('error', (err: Error) => {
      console.error('[db] idle client error (متجاهَل):', err?.message ?? String(err));
    });
    singleton = pgAdapter(pool);
  } else {
    fs.mkdirSync(config.pgliteDir, { recursive: true });
    const client = await PGlite.create({ dataDir: config.pgliteDir });
    singleton = pgliteAdapter(client);
  }
  return singleton;
}

export async function closeDb(): Promise<void> {
  if (singleton) { await singleton.close(); singleton = null; }
}

/**
 * مفتاح القفل الاستشاري للترحيلات. رقم ثابت خاص بهذا المشروع؛ لا يتعارض
 * مع أي قفل آخر لأنه لا أحد يستخدمه غيره.
 */
const MIGRATION_LOCK_KEY = 5176263;

/**
 * الترحيلات تعمل بدور المالك (superuser) لأنها تنشئ الجداول والسياسات نفسها.
 *
 * الترحيلات تُطبَّق تلقائيًا عند كل إقلاع للعملية (index.ts بينادي migrate()
 * قبل listen)، فمفيش خطوة يدوية ولا أمر db:migrate في النشرة.
 */
export async function migrate(db: Db, dir = config.migrationsDir): Promise<string[]> {
  return dbContext.run({ profileId: null, asOwner: true }, () => migrateInner(db, dir));
}

async function migrateInner(db: Db, dir: string): Promise<string[]> {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  // كل الترحيلات المعلّقة في معاملة واحدة، وأول أمر فيها هو القفل الاستشاري.
  //
  // ليه: لحظة تبديل النسخة على الاستضافة ممكن عمليتان تقلعان مع بعض على نفس
  // القاعدة. من غير قفل، الاتنين يقرأوا قايمة الترحيلات في نفس اللحظة ويحاولوا
  // يطبّقوا نفس الملف → التانية تفشل (أو أسوأ: تطبّق نص ترحيل). بالقفل، التانية
  // تستنى عند أول سطر لحد ما الأولى تعمل commit، وبعدها تقرأ القايمة فتلاقي
  // كل حاجة متطبقة وتخرج بقائمة فاضية.
  //
  // استخدمت pg_advisory_xact_lock مش pg_advisory_lock: القفل بيفتح تلقائيًا مع
  // نهاية المعاملة (commit أو rollback)، فمستحيل يتسرّب لو العملية وقعت في النص،
  // ومش محتاجين نتذكّر نفكّه في finally.
  return db.tx(async (tx) => {
    await tx.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await tx.exec(`create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())`);
    const done = await tx.query<{ version: string }>('select version from schema_migrations');
    const seen = new Set(done.rows.map((r) => r.version));
    const applied: string[] = [];
    for (const file of files) {
      if (seen.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await tx.exec(sql);
      await tx.query('insert into schema_migrations(version) values ($1)', [file]);
      applied.push(file);
    }
    return applied;
  });
}
