import pg from 'pg'; import fs from 'fs';
const c = new pg.Client({connectionString: fs.readFileSync('/tmp/db.url','utf8').trim(), ssl:{rejectUnauthorized:false}});
await c.connect();
const r = (await c.query("select (select count(*) from profiles)::int p,(select count(*) from educational_files)::int f,(select count(*) from file_blobs)::int b,(select count(*) from students)::int s,(select count(*) from grades)::int g")).rows[0];
console.log('state', JSON.stringify(r));
const act = (await c.query("select count(*)::int n from pg_stat_activity where state='active' and query not like '%pg_stat_activity%'")).rows[0];
console.log('active queries', act.n);
await c.end();
