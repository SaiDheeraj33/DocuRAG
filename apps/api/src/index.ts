import { createApp } from './app';
import { migrate } from './db/migrate';
import { pool } from './db/pool';
import { env } from './env';
import { startWorker, stopWorker } from './jobs/queue';
import { logger } from './logger';

async function main(): Promise<void> {
  if (process.env.RUN_MIGRATIONS !== 'false') {
    const applied = await migrate();
    if (applied.length) logger.info({ applied }, 'migrations applied');
  }

  const server =
    env.ROLE === 'worker'
      ? undefined
      : createApp().listen(env.PORT, () =>
          logger.info({ port: env.PORT, role: env.ROLE }, 'api listening'),
        );
  if (env.ROLE !== 'api') await startWorker();

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    // Stop taking requests, let the job in hand finish, then close the pool.
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await stopWorker();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
