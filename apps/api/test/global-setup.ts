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

  // Behave like Supabase, which enables RLS on every new table through an
  // event trigger. Production sign-up broke because of it; the tests must see it too.
  const host = process.env.TEST_DB_HOST ?? 'localhost:5432';
  const su = new pg.Client({
    connectionString:
      process.env.TEST_SUPERUSER_URL ?? `postgres://postgres:postgres@${host}/docurag_test`,
  });
  await su.connect();
  await su.query(`
    create or replace function test_ensure_rls() returns event_trigger language plpgsql as $fn$
    declare obj record;
    begin
      for obj in select * from pg_event_trigger_ddl_commands() where command_tag = 'CREATE TABLE' and schema_name = 'public'
      loop
        execute format('alter table %s enable row level security', obj.object_identity);
      end loop;
    end $fn$`);
  await su.query('drop event trigger if exists test_ensure_rls');
  await su.query(
    "create event trigger test_ensure_rls on ddl_command_end when tag in ('CREATE TABLE') execute function test_ensure_rls()",
  );
  await su.end();
  const { migrate } = await import('../src/db/migrate');
  await migrate();
}
