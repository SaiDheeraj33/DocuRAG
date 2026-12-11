import pg from 'pg';
import { env } from '../env';

function sslOption(): pg.PoolConfig['ssl'] {
  if (env.DATABASE_SSL === 'require') return true;
  if (env.DATABASE_SSL === 'no-verify') return { rejectUnauthorized: false };
  return undefined;
}

/**
 * The only pool request handlers use. It connects as `docurag_app`, a role that
 * owns no tables and cannot bypass row-level security.
 */
export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  ssl: sslOption(),
  max: 10,
  idleTimeoutMillis: 30_000,
});

export type Db = pg.PoolClient;

/**
 * Run `fn` in a transaction that is scoped to one user. Every content table has
 * a policy `owner_id = current_setting('app.user_id')`, so inside `fn` the
 * database can only see and write that user's rows.
 *
 * Keep these transactions short: do not call external services inside `fn`.
 */
export async function withUser<T>(userId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    // set_config(..., true) is transaction-local, so it cannot leak to the next
    // request that reuses this pooled connection.
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** pgvector literal for a query parameter. */
export function toVector(v: number[]): string {
  return `[${v.join(',')}]`;
}

export function migrationPoolConfig(): pg.PoolConfig {
  return {
    connectionString: env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL,
    ssl: sslOption(),
    max: 1,
  };
}
