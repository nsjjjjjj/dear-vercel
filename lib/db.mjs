import { readFileSync } from 'node:fs';
import pg from 'pg';

// Parse PostgreSQL BIGINT / INT8 (OID 20) as JS Number so IDs, timestamps, and counts behave identically.
pg.types.setTypeParser(20, val => (val === null ? null : Number(val)));

const { Pool } = pg;
const supabaseCa = readFileSync(new URL('./supabase-ca.pem', import.meta.url));

function createExecutor(client) {
  return {
    async query(sql, params = []) {
      const res = await client.query(sql, params);
      return res.rows;
    },
    async one(sql, params = []) {
      const res = await client.query(sql, params);
      return res.rows[0] || null;
    },
    async run(sql, params = []) {
      const res = await client.query(sql, params);
      return { rowCount: res.rowCount || 0, rows: res.rows };
    },
  };
}

let cachedPool = null;

export function createPgDb(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) {
    throw Error('DATABASE_URL 환경 변수가 설정되지 않았습니다. Supabase 연결 주소를 입력해 주세요.');
  }
  const url = new URL(databaseUrl);
  const hostname = url.hostname;
  const isSupabase = hostname.endsWith('.pooler.supabase.com') || hostname.endsWith('.supabase.co');
  for (const option of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl', 'uselibpqcompat']) {
    url.searchParams.delete(option);
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  const pool = cachedPool && cachedPool._url === databaseUrl
    ? cachedPool
    : new Pool({
      connectionString: url.href,
      max: 5,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 10000,
      ssl: isLocal ? false : { rejectUnauthorized: true, ...(isSupabase ? { ca: supabaseCa } : {}) },
    });
  pool._url = databaseUrl;
  cachedPool = pool;

  const base = createExecutor(pool);
  return {
    ...base,
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(createExecutor(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
      if (cachedPool === pool) cachedPool = null;
    },
  };
}
