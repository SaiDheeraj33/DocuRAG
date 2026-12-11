// Runs once before the whole suite: rebuild the test database from the migrations.
import pg from 'pg';

export default async function setup(): Promise<void> {
  await import('./setup-env');
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const tables = await owner.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public'",
  );
  for (const { tablename } of tables.rows)
    await owner.query(`drop table if exists "${tablename}" cascade`);
  await owner.query('drop function if exists usage_neurons_today()');
  await owner.end();
  const { migrate } = await import('../src/db/migrate');
  await migrate();
}
