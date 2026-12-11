import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app';
import { drainQueue } from '../src/jobs/queue';

export const app = createApp();
export const ORIGIN = 'http://localhost:3000';

let counter = 0;

export interface TestUser {
  agent: ReturnType<typeof request.agent>;
  email: string;
  id: string;
}

/** Sign up a fresh user and return an agent that carries their session cookie. */
export async function signUp(label = 'user'): Promise<TestUser> {
  const email = `${label}-${Date.now()}-${++counter}@example.com`;
  const agent = request.agent(app);
  const res = await agent
    .post('/api/auth/sign-up/email')
    .set('Origin', ORIGIN)
    .send({ name: label, email, password: 'correct-horse-battery' });
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${res.text}`);
  return { agent, email, id: res.body.user.id };
}

/** Upload a text document and wait until it has been processed. */
export async function uploadText(
  user: TestUser,
  filename: string,
  text: string,
  replaces?: string,
) {
  const req = user.agent.post('/api/documents').set('Origin', ORIGIN);
  if (replaces) req.field('replaces', replaces);
  const res = await req.attach('file', Buffer.from(text, 'utf8'), filename);
  if (res.status === 201) await drainQueue();
  return res;
}

export interface Asked {
  status: number;
  events: { type: string; [key: string]: unknown }[];
  message?: {
    status: string;
    content: string;
    citations: {
      quote: string;
      verified: boolean;
      documentId: string;
      versionNo: number;
      chunkId: string;
    }[];
    nearest: { chunkId: string }[];
  };
}

/** Ask a question in a new conversation and collect the streamed events. */
export async function ask(
  user: TestUser,
  question: string,
  conversationId?: string,
): Promise<Asked & { conversationId: string }> {
  let id = conversationId;
  if (!id) {
    const conv = await user.agent.post('/api/conversations').set('Origin', ORIGIN).send({});
    id = conv.body.id as string;
  }
  const res = await user.agent
    .post(`/api/conversations/${id}/messages`)
    .set('Origin', ORIGIN)
    .send({ content: question })
    .buffer(true)
    .parse((r, cb) => {
      let data = '';
      r.on('data', (c: Buffer) => (data += c.toString('utf8')));
      r.on('end', () => cb(null, data));
    });
  const raw = typeof res.body === 'string' ? res.body : '';
  const events = raw
    .split('\n\n')
    .filter((b) => b.startsWith('data: '))
    .map((b) => JSON.parse(b.slice(6)));
  const done = events.find((e) => e.type === 'done');
  return { status: res.status, events, message: done?.message, conversationId: id };
}

/**
 * A superuser connection, to check what is really in the database. Superusers
 * bypass row-level security; the app's own roles (including the table owner,
 * because RLS is FORCED) cannot.
 */
export async function asSuperuser<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const host = process.env.TEST_DB_HOST ?? 'localhost:5432';
  const db = new pg.Client({
    connectionString:
      process.env.TEST_SUPERUSER_URL ?? `postgres://postgres:postgres@${host}/docurag_test`,
  });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

export const CONTENT_TABLES = [
  'documents',
  'document_versions',
  'chunks',
  'overviews',
  'conversations',
  'messages',
];
