import { getDb, dbContext } from './server/src/db.js';
const db = await getDb();
const r = await dbContext.run({ profileId: null, asOwner: true }, () => db.query(`select current_user cu, (select rolsuper from pg_roles where rolname = current_user) su`));
console.log(JSON.stringify(r.rows));
