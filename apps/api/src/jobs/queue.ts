import { CapacityError, ProviderError } from '../ai';
import { pool, withUser } from '../db/pool';
import type { Db } from '../db/pool';
import { ParseError } from '../ingest/parse';
import { ingestVersion } from '../ingest/pipeline';
import { logger } from '../logger';
import { nextResetAt } from '../usage';

/**
 * A small Postgres-backed job queue: one table, claimed with
 * FOR UPDATE SKIP LOCKED so several workers could run without taking the same
 * job. It exists so uploads return immediately and so a crash or restart in
 * the middle of processing resumes instead of losing the document.
 */

const POLL_MS = 3000;
const MAX_ATTEMPTS = 3;
const STALE_AFTER = "interval '15 minutes'";

interface Job {
  id: string;
  owner_id: string;
  version_id: string;
  attempts: number;
}

let timer: NodeJS.Timeout | undefined;
let running = false;
let stopped = true;
let idle: Promise<void> = Promise.resolve();

/** Queue a version for processing. Call inside the transaction that creates the version. */
export async function enqueueIngest(db: Db, ownerId: string, versionId: string): Promise<void> {
  await db.query("insert into jobs (kind, owner_id, version_id) values ('ingest', $1, $2)", [
    ownerId,
    versionId,
  ]);
}

/** Wake the worker now instead of waiting for the next poll. */
export function nudge(): void {
  if (stopped) return;
  clearTimeout(timer);
  timer = setTimeout(tick, 0);
}

async function claim(): Promise<Job | undefined> {
  const { rows } = await pool.query<Job>(
    `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
     where id = (
       select id from jobs
       where status = 'queued' and run_after <= now()
       order by created_at
       for update skip locked
       limit 1
     )
     returning id, owner_id, version_id, attempts`,
  );
  return rows[0];
}

async function failVersion(job: Job, message: string): Promise<void> {
  await withUser(job.owner_id, (db) =>
    db.query(
      "update document_versions set status = 'failed', stage = null, error = $2 where id = $1 and status = 'processing'",
      [job.version_id, message],
    ),
  );
}

async function run(job: Job): Promise<void> {
  try {
    await ingestVersion(job.owner_id, job.version_id);
    await pool.query("update jobs set status = 'done', locked_at = null where id = $1", [job.id]);
  } catch (err) {
    const finish = (lastError: string) =>
      pool.query(
        "update jobs set status = 'failed', locked_at = null, last_error = $2 where id = $1",
        [job.id, lastError],
      );

    if (err instanceof ParseError) {
      // The file itself is the problem. Retrying will not help; tell the user why.
      await failVersion(job, err.userMessage);
      await finish(err.message);
    } else if (err instanceof CapacityError) {
      await failVersion(
        job,
        `Today's free AI capacity is used up, so this file could not be indexed. Retry after ${nextResetAt().toISOString().slice(11, 16)} UTC.`,
      );
      await finish('capacity');
    } else if (job.attempts < MAX_ATTEMPTS) {
      logger.warn(
        { jobId: job.id, attempt: job.attempts, err: (err as Error).message },
        'ingest failed, will retry',
      );
      await pool.query(
        "update jobs set status = 'queued', locked_at = null, last_error = $2, run_after = now() + make_interval(secs => $3) where id = $1",
        [job.id, (err as Error).message.slice(0, 500), 20 * job.attempts],
      );
    } else {
      logger.error({ jobId: job.id, err }, 'ingest failed permanently');
      const message =
        err instanceof ProviderError
          ? 'The AI service was unavailable while indexing this file. Please retry.'
          : 'Something went wrong while processing this file. Please retry.';
      await failVersion(job, message);
      await finish((err as Error).message.slice(0, 500));
    }
  }
}

async function tick(): Promise<void> {
  if (running || stopped) return;
  running = true;
  let release!: () => void;
  idle = new Promise((r) => (release = r));
  try {
    // A job whose worker died mid-run goes back in the queue.
    await pool.query(
      `update jobs set status = 'queued', locked_at = null where status = 'running' and locked_at < now() - ${STALE_AFTER}`,
    );
    for (let job = await claim(); job && !stopped; job = await claim()) await run(job);
  } catch (err) {
    logger.error({ err }, 'job worker error');
  } finally {
    running = false;
    release();
    if (!stopped) timer = setTimeout(tick, POLL_MS);
  }
}

export async function startWorker(): Promise<void> {
  // This process is the only worker, so anything marked running is left over from a crash.
  await pool.query("update jobs set status = 'queued', locked_at = null where status = 'running'");
  stopped = false;
  timer = setTimeout(tick, 0);
}

export async function stopWorker(): Promise<void> {
  stopped = true;
  clearTimeout(timer);
  await idle;
}

/** Test helper: process everything currently queued, then return. */
export async function drainQueue(): Promise<void> {
  for (let job = await claim(); job; job = await claim()) await run(job);
}
