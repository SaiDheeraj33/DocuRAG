import type { Usage } from './ai';
import { pool, withUser } from './db/pool';
import type { Db } from './db/pool';
import { env } from './env';
import { HttpError } from './http/errors';

/**
 * The AI allowance is free but small, and shared by every user of the
 * deployment. These checks keep one visitor from using all of it and turn
 * "the provider is out of quota" into a clear message.
 */

export type UsageKind = 'question' | 'embed' | 'rerank' | 'chat' | 'overview';

export async function recordUsage(ownerId: string, kind: UsageKind, usage?: Usage): Promise<void> {
  await withUser(ownerId, (db) =>
    db.query(
      'insert into usage_events (owner_id, kind, model, tokens_in, tokens_out, neurons) values ($1, $2, $3, $4, $5, $6)',
      [
        ownerId,
        kind,
        usage?.model ?? null,
        usage?.tokensIn ?? 0,
        usage?.tokensOut ?? 0,
        usage?.neurons ?? 0,
      ],
    ),
  );
}

/** Midnight UTC, when Cloudflare's daily allowance resets. */
export function nextResetAt(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export async function neuronsUsedToday(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>('select usage_neurons_today() as n');
  return Number(rows[0]?.n ?? 0);
}

export async function capacityAvailable(): Promise<boolean> {
  return (await neuronsUsedToday()) < env.DAILY_NEURON_BUDGET;
}

export async function questionsToday(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    "select count(*) as n from usage_events where kind = 'question' and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'",
  );
  return Number(rows[0]?.n ?? 0);
}

export class CapacityExhausted extends HttpError {
  constructor() {
    super(
      429,
      'capacity',
      `Today's free AI capacity is used up. It resets at ${nextResetAt().toISOString().slice(11, 16)} UTC.`,
    );
  }
}

export async function assertCanAsk(ownerId: string): Promise<void> {
  const asked = await withUser(ownerId, questionsToday);
  if (asked >= env.USER_DAILY_QUESTIONS) {
    throw new HttpError(
      429,
      'quota',
      `You have reached today's limit of ${env.USER_DAILY_QUESTIONS} questions. It resets at midnight UTC.`,
    );
  }
  if (!(await capacityAvailable())) throw new CapacityExhausted();
}
