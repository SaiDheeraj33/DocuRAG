import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { logger } from '../logger';
import { migrationPoolConfig } from './pool';

function migrationsDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'migrations'),
    path.resolve(process.cwd(), 'apps/api/migrations'),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found)
    throw new Error(`migrations directory not found (looked in ${candidates.join(', ')})`);
  return found;
}

/**
 * Apply pending SQL migrations, in filename order, each in its own transaction.
 * Runs as the table-owner role, never as the app role.
 */
export async function migrate(config: pg.PoolConfig = migrationPoolConfig()): Promise<string[]> {
  const client = new pg.Client(config);
  await client.connect();
  const applied: string[] = [];
  try {
    // One migrator at a time, even if two instances start together.
    await client.query('select pg_advisory_lock(727274)');
    await client.query(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const done = new Set(
      (await client.query<{ name: string }>('select name from schema_migrations')).rows.map(
        (r) => r.name,
      ),
    );
    const dir = migrationsDir();
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(path.join(dir, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
        applied.push(file);
        logger.info({ migration: file }, 'migration applied');
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock(727274)').catch(() => undefined);
    await client.end();
  }
  return applied;
}
