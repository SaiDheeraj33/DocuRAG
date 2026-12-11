import type {
  ChatEvent,
  CitationDto,
  ConversationDetailDto,
  ConversationDto,
  MessageDto,
  PassageDto,
  Segment,
} from '@docurag/shared';
import { Router } from 'express';
import type { Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireUser, userId } from '../auth/middleware';
import { withUser } from '../db/pool';
import type { Db } from '../db/pool';
import { handler, notFound, uuidParam } from '../http/errors';
import { logger } from '../logger';
import { answerQuestion } from '../rag/answer';
import { assertCanAsk, recordUsage } from '../usage';

export const conversations = Router();
conversations.use(requireUser);

interface ConversationRow {
  id: string;
  title: string;
  scope_document_ids: string[] | null;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageDto['status'];
  segments: Segment[];
  citations: CitationDto[];
  meta: { nearestChunkIds?: string[] };
  created_at: Date;
}

const conversationDto = (c: ConversationRow): ConversationDto => ({
  id: c.id,
  title: c.title,
  scopeDocumentIds: c.scope_document_ids,
  createdAt: c.created_at.toISOString(),
  updatedAt: c.updated_at.toISOString(),
});

const REDACTED_TEXT = 'This answer was removed because a document it quoted has been deleted.';

/** Load "closest passages" by id at read time, so they disappear with their document. */
async function loadPassages(db: Db, ids: string[]): Promise<Map<string, PassageDto>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<PassageDto>(
    `select c.id as "chunkId", c.document_id as "documentId", d.title as "documentTitle",
            c.page_start as "pageStart", c.page_end as "pageEnd", c.section_path as "sectionPath", c.kind, c.content
     from chunks c join documents d on d.id = c.document_id
     where c.id = any($1)`,
    [ids],
  );
  return new Map(rows.map((r) => [r.chunkId, r]));
}

async function messageDtos(db: Db, rows: MessageRow[]): Promise<MessageDto[]> {
  const passages = await loadPassages(
    db,
    rows.flatMap((r) => r.meta?.nearestChunkIds ?? []),
  );
  return rows.map((m) => {
    const redacted = m.status === 'redacted';
    return {
      id: m.id,
      role: m.role,
      content: redacted ? REDACTED_TEXT : m.content,
      status: m.status,
      segments: redacted ? [{ type: 'text', text: REDACTED_TEXT }] : m.segments,
      citations: redacted ? [] : m.citations,
      nearest: (m.meta?.nearestChunkIds ?? [])
        .map((id) => passages.get(id))
        .filter((p): p is PassageDto => Boolean(p)),
      createdAt: m.created_at.toISOString(),
    };
  });
}

const MESSAGE_COLUMNS = 'id, role, content, status, segments, citations, meta, created_at';

conversations.get(
  '/',
  handler(async (_req, res) => {
    const { rows } = await withUser(userId(res), (db) =>
      db.query<ConversationRow>(
        'select id, title, scope_document_ids, created_at, updated_at from conversations order by updated_at desc limit 100',
      ),
    );
    res.json(rows.map(conversationDto));
  }),
);

const scopeSchema = z.array(z.string().uuid()).max(50).nullable().optional();

/** Keep only ids of documents this user actually has (RLS does the filtering). */
async function validScope(db: Db, ids: string[] | null | undefined): Promise<string[] | null> {
  if (!ids || ids.length === 0) return null;
  const { rows } = await db.query<{ id: string }>('select id from documents where id = any($1)', [
    ids,
  ]);
  return rows.length ? rows.map((r) => r.id) : null;
}

conversations.post(
  '/',
  handler(async (req, res) => {
    const owner = userId(res);
    const scope = scopeSchema.parse(req.body?.scopeDocumentIds);
    const row = await withUser(owner, async (db) => {
      const { rows } = await db.query<ConversationRow>(
        `insert into conversations (owner_id, scope_document_ids) values ($1, $2)
         returning id, title, scope_document_ids, created_at, updated_at`,
        [owner, await validScope(db, scope)],
      );
      return rows[0]!;
    });
    res.status(201).json(conversationDto(row));
  }),
);

conversations.get(
  '/:id',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const dto = await withUser(userId(res), async (db) => {
      const conv = await db.query<ConversationRow>(
        'select id, title, scope_document_ids, created_at, updated_at from conversations where id = $1',
        [id],
      );
      if (!conv.rows[0]) return null;
      const msgs = await db.query<MessageRow>(
        `select ${MESSAGE_COLUMNS} from messages where conversation_id = $1 order by created_at, id`,
        [id],
      );
      return {
        ...conversationDto(conv.rows[0]),
        messages: await messageDtos(db, msgs.rows),
      } satisfies ConversationDetailDto;
    });
    if (!dto) throw notFound('Conversation not found.');
    res.json(dto);
  }),
);

conversations.delete(
  '/:id',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const result = await withUser(userId(res), (db) =>
      db.query('delete from conversations where id = $1', [id]),
    );
    if (result.rowCount !== 1) throw notFound('Conversation not found.');
    res.status(204).end();
  }),
);

// ── Ask a question (streamed reply) ───────────────────────────────────────
const askLimiter = rateLimit({
  windowMs: 60_000,
  limit: 12,
  keyGenerator: (_req, res) => String(res.locals.userId),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: {
      code: 'rate_limited',
      message: 'You are sending questions too quickly. Wait a moment and try again.',
    },
  },
});

const askSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Type a question.')
    .max(2000, 'That question is too long (2000 characters max).'),
  scopeDocumentIds: scopeSchema,
});

function openStream(res: Response): (event: ChatEvent) => void {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  return (event) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
}

conversations.post(
  '/:id/messages',
  askLimiter,
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const owner = userId(res);
    const body = askSchema.parse(req.body);

    // Everything that can be rejected is checked before the stream opens, so
    // errors arrive as ordinary HTTP responses.
    await assertCanAsk(owner);
    const prepared = await withUser(owner, async (db) => {
      const conv = await db.query<ConversationRow>(
        'select id, title, scope_document_ids, created_at, updated_at from conversations where id = $1 for update',
        [id],
      );
      if (!conv.rows[0]) return null;
      const scope =
        body.scopeDocumentIds === undefined
          ? await validScope(db, conv.rows[0].scope_document_ids)
          : await validScope(db, body.scopeDocumentIds);
      const history = await db.query<{ role: 'user' | 'assistant'; content: string }>(
        `select role, content from (
           select role, content, created_at from messages
           where conversation_id = $1 and status in ('ok', 'not_found') order by created_at desc limit 6
         ) recent order by created_at`,
        [id],
      );
      const isFirst = history.rows.length === 0 && conv.rows[0].title === 'New chat';
      const user = await db.query<MessageRow>(
        `insert into messages (conversation_id, owner_id, role, content) values ($1, $2, 'user', $3)
         returning ${MESSAGE_COLUMNS}`,
        [id, owner, body.content],
      );
      await db.query(
        'update conversations set scope_document_ids = $2, title = $3, updated_at = now() where id = $1',
        [id, scope, isFirst ? body.content.replace(/\s+/g, ' ').slice(0, 70) : conv.rows[0].title],
      );
      return { scope, history: history.rows, userMessage: (await messageDtos(db, user.rows))[0]! };
    });
    if (!prepared) throw notFound('Conversation not found.');
    await recordUsage(owner, 'question');

    const send = openStream(res);
    send({ type: 'user', message: prepared.userMessage });

    // Stop generating if the user closes the tab or presses stop.
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    try {
      const answer = await answerQuestion({
        ownerId: owner,
        question: body.content,
        history: prepared.history,
        scope: prepared.scope,
        signal: abort.signal,
        onStatus: (stage) => send({ type: 'status', stage }),
        onText: (text) => send({ type: 'text', text }),
        onCitation: (citation) => send({ type: 'citation', citation }),
      });

      const saved = await withUser(owner, async (db) => {
        const msg = await db.query<MessageRow>(
          `insert into messages (conversation_id, owner_id, role, content, status, segments, citations, cited_document_ids, meta)
           values ($1, $2, 'assistant', $3, $4, $5, $6, $7, $8)
           returning ${MESSAGE_COLUMNS}`,
          [
            id,
            owner,
            answer.content,
            answer.status,
            JSON.stringify(answer.segments),
            JSON.stringify(answer.citations),
            [...new Set(answer.citations.map((c) => c.documentId))],
            JSON.stringify({ ...answer.meta, nearestChunkIds: answer.nearestChunkIds }),
          ],
        );
        const conv = await db.query<ConversationRow>(
          'update conversations set updated_at = now() where id = $1 returning id, title, scope_document_ids, created_at, updated_at',
          [id],
        );
        return {
          message: (await messageDtos(db, msg.rows))[0]!,
          conversation: conversationDto(conv.rows[0]!),
        };
      });
      send({ type: 'done', ...saved });
    } catch (err) {
      if (!abort.signal.aborted) {
        logger.error({ err, conversationId: id }, 'answer failed');
        send({ type: 'error', message: 'Something went wrong while answering. Please try again.' });
      }
    } finally {
      res.end();
    }
  }),
);
