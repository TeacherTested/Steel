// Postgres in production (DATABASE_URL). On your own computer, an embedded
// Postgres that keeps its data in the .data folder, so there is nothing to install.
import { readFile } from 'node:fs/promises';

export async function openDb({ url, dataDir } = {}) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');

  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    pool.on('error', err => console.error('Database connection dropped:', err.message));
    await pool.query(schema);
    return {
      q: async (sql, params) => (await pool.query(sql, params)).rows,
      tx: async fn => {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const out = await fn(async (sql, params) => (await client.query(sql, params)).rows);
          await client.query('commit');
          return out;
        } catch (err) {
          await client.query('rollback').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }

  let PGlite;
  try {
    ({ PGlite } = await import('@electric-sql/pglite'));
  } catch {
    throw new Error('DATABASE_URL is not set. A hosted copy of Steel needs a Postgres connection string.');
  }
  const lite = await PGlite.create(dataDir);
  await lite.exec(schema);
  return {
    q: async (sql, params) => (await lite.query(sql, params)).rows,
    tx: fn => lite.transaction(t => fn(async (sql, params) => (await t.query(sql, params)).rows)),
    close: () => lite.close(),
  };
}
