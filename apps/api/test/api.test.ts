import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { app, ask, asSuperuser, CONTENT_TABLES, ORIGIN, signUp, uploadText } from './helpers';
import request from 'supertest';

afterAll(async () => {
  await pool.end();
});

const CONTRACT_V1 = `# Services Agreement

## Termination

Either party may terminate this agreement by giving thirty (30) days written notice to the other party.

## Fees

The monthly fee is 4,000 euros, payable within fourteen days of invoice.`;

const CONTRACT_V2 = CONTRACT_V1.replace('thirty (30) days', 'ninety (90) days');

const filesOnDisk = (userId: string) => {
  const dir = path.join(process.env.FILE_STORE_DIR!, userId);
  return existsSync(dir) ? readdirSync(dir).length : 0;
};

describe('answers', () => {
  it('answers from the document with a quote that our code verified', async () => {
    const alice = await signUp('alice');
    const up = await uploadText(alice, 'services-agreement.md', CONTRACT_V1);
    expect(up.status).toBe(201);

    const docs = await alice.agent.get('/api/documents');
    expect(docs.body).toHaveLength(1);
    expect(docs.body[0].current.status).toBe('ready');
    expect(docs.body[0].current.stats.chunks).toBeGreaterThan(0);

    const res = await ask(alice, 'How many days written notice to terminate?');
    expect(res.status).toBe(200);
    expect(res.message?.status).toBe('ok');
    expect(res.message?.content).toContain('thirty (30) days');
    expect(res.message?.citations.length).toBeGreaterThan(0);
    expect(res.message?.citations.every((c) => c.verified)).toBe(true);
    // Text was streamed before the final message.
    expect(res.events.some((e) => e.type === 'text')).toBe(true);
    expect(res.events.some((e) => e.type === 'citation')).toBe(true);
  });

  it('declines instead of guessing when the documents do not contain the answer', async () => {
    const bob = await signUp('bob');
    await uploadText(bob, 'services-agreement.md', CONTRACT_V1);
    const res = await ask(bob, 'Which airline flies to Reykjavik on Sundays?');
    expect(res.message?.status).toBe('not_found');
    expect(res.message?.citations).toEqual([]);
    expect(res.message?.content).toMatch(/couldn't find/i);
  });

  it('declines when the user has no documents at all', async () => {
    const carol = await signUp('carol');
    const res = await ask(carol, 'How many days written notice to terminate?');
    expect(res.message?.status).toBe('not_found');
  });
});

describe('privacy: one user can never reach another user’s data', () => {
  it('returns 404 or nothing for every route when given someone else’s ids', async () => {
    const alice = await signUp('alice');
    const mallory = await signUp('mallory');
    const up = await uploadText(alice, 'secret-plan.md', CONTRACT_V1);
    const docId = up.body.id as string;
    const asked = await ask(alice, 'How many days written notice to terminate?');
    const chunkId = asked.message!.citations[0]!.chunkId;

    // Mallory sees none of it in her own lists.
    expect((await mallory.agent.get('/api/documents')).body).toEqual([]);
    expect((await mallory.agent.get('/api/conversations')).body).toEqual([]);

    // And cannot address it directly. Same answer as for an id that does not exist.
    const get = (url: string) => mallory.agent.get(url);
    const mutate = (method: 'post' | 'patch' | 'delete', url: string) =>
      mallory.agent[method](url).set('Origin', ORIGIN);
    expect((await get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await get(`/api/documents/${docId}/file`)).status).toBe(404);
    expect((await get(`/api/chunks/${chunkId}`)).status).toBe(404);
    expect((await get(`/api/conversations/${asked.conversationId}`)).status).toBe(404);
    expect(
      (await mutate('patch', `/api/documents/${docId}`).send({ title: 'mine now' })).status,
    ).toBe(404);
    expect((await mutate('post', `/api/documents/${docId}/retry`)).status).toBe(404);
    expect((await mutate('delete', `/api/documents/${docId}`)).status).toBe(404);
    expect((await mutate('delete', `/api/conversations/${asked.conversationId}`)).status).toBe(404);
    expect(
      (
        await mutate('post', `/api/conversations/${asked.conversationId}/messages`).send({
          content: 'hi',
        })
      ).status,
    ).toBe(404);

    // She cannot attach her upload to Alice's document as a "new version".
    const hijack = await uploadText(mallory, 'secret-plan.md', 'replacement text', docId);
    expect(hijack.status).toBe(404);

    // Her questions never retrieve Alice's passages, even when scoped to Alice's document id.
    const conv = await mallory.agent
      .post('/api/conversations')
      .set('Origin', ORIGIN)
      .send({ scopeDocumentIds: [docId] });
    expect(conv.body.scopeDocumentIds).toBeNull();
    const res = await ask(mallory, 'How many days written notice to terminate?', conv.body.id);
    expect(res.message?.status).toBe('not_found');
    expect(res.message?.nearest).toEqual([]);

    // Alice still has everything.
    expect((await alice.agent.get(`/api/documents/${docId}`)).status).toBe(200);
    expect((await alice.agent.get(`/api/documents/${docId}/file`)).status).toBe(200);
  });

  it('enforces isolation in the database itself, not only in route code', async () => {
    const alice = await signUp('alice');
    const eve = await signUp('eve');
    await uploadText(alice, 'db-level.md', CONTRACT_V1);

    // The app role with no user set sees no content rows at all.
    for (const table of CONTENT_TABLES) {
      const { rows } = await pool.query(`select count(*)::int as n from ${table}`);
      expect(rows[0].n, table).toBe(0);
    }

    // As Eve, an unfiltered query returns only Eve's rows, and she cannot write rows owned by Alice.
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.user_id', $1, true)", [eve.id]);
      expect((await client.query('select count(*)::int as n from chunks')).rows[0].n).toBe(0);
      expect((await client.query('update documents set title = $1', ['hacked'])).rowCount).toBe(0);
      expect((await client.query('delete from chunks')).rowCount).toBe(0);
      await expect(
        client.query('insert into documents (owner_id, title) values ($1, $2)', [
          alice.id,
          'planted',
        ]),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.query('rollback');
      client.release();
    }

    // The app role is not allowed to switch row-level security off.
    await expect(pool.query('alter table chunks disable row level security')).rejects.toThrow(
      /must be owner/,
    );
  });

  it('rejects requests without a session, and cookie requests from another site', async () => {
    expect((await request(app).get('/api/documents')).status).toBe(401);
    expect((await request(app).get('/api/me')).status).toBe(401);
    const alice = await signUp('alice');
    const crossSite = await alice.agent
      .post('/api/conversations')
      .set('Origin', 'https://evil.example')
      .send({});
    expect(crossSite.status).toBe(403);
    const noOrigin = await alice.agent.post('/api/conversations').send({});
    expect(noOrigin.status).toBe(403);
  });

  it('accepts a short-lived token for direct calls and rejects a bad one', async () => {
    const alice = await signUp('alice');
    const { body } = await alice.agent.get('/api/token');
    const ok = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${body.token}`);
    expect(ok.status).toBe(200);
    const bad = await request(app).get('/api/documents').set('Authorization', 'Bearer not.a.token');
    expect(bad.status).toBe(401);
  });
});

describe('versions: answers never come from a replaced version', () => {
  it('switches to the new version and purges the old one', async () => {
    const alice = await signUp('alice');
    const v1 = await uploadText(alice, 'services-agreement.md', CONTRACT_V1);
    const docId = v1.body.id as string;
    const before = await ask(alice, 'How many days written notice to terminate?');
    expect(before.message?.content).toContain('thirty (30) days');

    // The app suggests the existing document when the name looks like a new version.
    const suggestion = await alice.agent
      .get('/api/documents/suggest')
      .query({ filename: 'Services Agreement v2 FINAL.md' });
    expect(suggestion.body?.documentId).toBe(docId);

    const v2 = await uploadText(alice, 'services-agreement-v2.md', CONTRACT_V2, docId);
    expect(v2.status).toBe(201);

    const detail = await alice.agent.get(`/api/documents/${docId}`);
    expect(detail.body.current.versionNo).toBe(2);
    expect(
      detail.body.versions.map((v: { versionNo: number; status: string }) => [
        v.versionNo,
        v.status,
      ]),
    ).toEqual([
      [2, 'ready'],
      [1, 'purged'],
    ]);

    // The new version says what changed, in its own words only.
    const changes = detail.body.current.stats.changes;
    expect(changes).toMatchObject({ fromVersion: 1, added: [], removed: [] });
    expect(changes.changed).toHaveLength(1);
    expect(changes.changed[0].section).toMatch(/Termination/);
    expect(changes.changed[0].newText[0]).toContain('ninety (90) days');
    expect(changes.changed[0].removedCount).toBe(1);
    expect(JSON.stringify(changes)).not.toContain('thirty');

    const after = await ask(alice, 'How many days written notice to terminate?');
    expect(after.message?.status).toBe('ok');
    expect(after.message?.content).toContain('ninety (90) days');
    expect(after.message?.content).not.toContain('thirty');
    expect(after.message?.citations.every((c) => c.versionNo === 2)).toBe(true);

    // Nothing searchable is left of version 1: no passages, no file, no key.
    await asSuperuser(async (db) => {
      const old = await db.query(
        `select v.storage_key, v.wrapped_key, (select count(*)::int from chunks c where c.version_id = v.id) as chunks
         from document_versions v where v.document_id = $1 and v.version_no = 1`,
        [docId],
      );
      expect(old.rows[0]).toEqual({ storage_key: null, wrapped_key: null, chunks: 0 });
      const text = await db.query(
        "select count(*)::int as n from chunks where document_id = $1 and content like '%thirty (30)%'",
        [docId],
      );
      expect(text.rows[0].n).toBe(0);
    });
    expect(filesOnDisk(alice.id)).toBe(1);

    // A third version purges the second, including the new wording its change list quoted.
    await uploadText(
      alice,
      'services-agreement-v3.md',
      CONTRACT_V2.replace('4,000', '4,500'),
      docId,
    );
    await asSuperuser(async (db) => {
      const { rows } = await db.query(
        "select version_no, status, stats ? 'changes' as has_changes from document_versions where document_id = $1 order by version_no",
        [docId],
      );
      expect(rows).toEqual([
        { version_no: 1, status: 'purged', has_changes: false },
        { version_no: 2, status: 'purged', has_changes: false },
        { version_no: 3, status: 'ready', has_changes: true },
      ]);
    });
  });

  it('refuses an identical file instead of creating a duplicate', async () => {
    const alice = await signUp('alice');
    await uploadText(alice, 'a.md', CONTRACT_V1);
    const again = await uploadText(alice, 'renamed-copy.md', CONTRACT_V1);
    expect(again.status).toBe(409);
    expect((await alice.agent.get('/api/documents')).body).toHaveLength(1);
  });
});

describe('deletion: gone means gone', () => {
  it('removes the document, its passages, its file, and redacts answers that quoted it', async () => {
    const alice = await signUp('alice');
    const keep = await uploadText(
      alice,
      'handbook.md',
      '# Handbook\n\nEmployees receive twenty five days of annual leave per calendar year.',
    );
    const up = await uploadText(alice, 'services-agreement.md', CONTRACT_V1);
    const docId = up.body.id as string;
    const asked = await ask(alice, 'How many days written notice to terminate?');
    expect(asked.message?.status).toBe('ok');
    expect(filesOnDisk(alice.id)).toBe(2);

    const del = await alice.agent.delete(`/api/documents/${docId}`).set('Origin', ORIGIN);
    expect(del.status).toBe(200);
    // The receipt counts what was removed and what a check afterwards still found.
    expect(del.body).toMatchObject({
      title: 'services-agreement',
      removed: { versions: 1, files: 1, answersRedacted: 1 },
      remaining: { rows: 0, files: 0 },
    });
    expect(del.body.removed.passages).toBeGreaterThan(0);

    await asSuperuser(async (db) => {
      for (const table of ['document_versions', 'chunks', 'overviews', 'jobs']) {
        const col =
          table === 'jobs'
            ? 'version_id in (select id from document_versions where document_id = $1)'
            : 'document_id = $1';
        const { rows } = await db.query(`select count(*)::int as n from ${table} where ${col}`, [
          docId,
        ]);
        expect(rows[0].n, table).toBe(0);
      }
      expect(
        (await db.query('select count(*)::int as n from documents where id = $1', [docId])).rows[0]
          .n,
      ).toBe(0);
      // No copy of the text survives anywhere, including in chat history.
      const leftovers = await db.query(
        `select (select count(*) from chunks where owner_id = $1 and content like '%thirty (30)%')::int
              + (select count(*) from messages where owner_id = $1
                   and (content like '%thirty (30)%' or citations::text like '%thirty (30)%' or segments::text like '%thirty (30)%'))::int as n`,
        [alice.id],
      );
      expect(leftovers.rows[0].n).toBe(0);
    });
    expect(filesOnDisk(alice.id)).toBe(1);

    // The old answer is shown as removed, not silently kept.
    const convo = await alice.agent.get(`/api/conversations/${asked.conversationId}`);
    const answer = convo.body.messages.find((m: { role: string }) => m.role === 'assistant');
    expect(answer.status).toBe('redacted');
    expect(answer.citations).toEqual([]);
    expect(answer.content).not.toContain('thirty');

    // Asking again no longer finds it; the other document is untouched.
    const again = await ask(alice, 'How many days written notice to terminate?');
    expect(again.message?.status).toBe('not_found');
    expect((await alice.agent.get(`/api/documents/${keep.body.id}`)).status).toBe(200);
    const other = await ask(alice, 'How many days of annual leave do employees receive?');
    expect(other.message?.status).toBe('ok');
  });

  it('deletes the whole account and everything in it', async () => {
    const alice = await signUp('alice');
    await uploadText(alice, 'services-agreement.md', CONTRACT_V1);
    await ask(alice, 'How many days written notice to terminate?');

    const wrong = await alice.agent
      .delete('/api/account')
      .set('Origin', ORIGIN)
      .send({ confirmEmail: 'someone@else.com' });
    expect(wrong.status).toBe(400);

    const del = await alice.agent
      .delete('/api/account')
      .set('Origin', ORIGIN)
      .send({ confirmEmail: alice.email });
    expect(del.status).toBe(204);

    await asSuperuser(async (db) => {
      for (const table of [...CONTENT_TABLES, 'usage_events', 'jobs']) {
        const { rows } = await db.query(
          `select count(*)::int as n from ${table} where owner_id = $1`,
          [alice.id],
        );
        expect(rows[0].n, table).toBe(0);
      }
      expect(
        (await db.query('select count(*)::int as n from "user" where id = $1', [alice.id])).rows[0]
          .n,
      ).toBe(0);
      expect(
        (await db.query('select count(*)::int as n from session where "userId" = $1', [alice.id]))
          .rows[0].n,
      ).toBe(0);
    });
    expect(filesOnDisk(alice.id)).toBe(0);
    expect((await alice.agent.get('/api/me')).status).toBe(401);
  });
});

describe('uploads', () => {
  it('rejects unsupported and disguised files', async () => {
    const alice = await signUp('alice');
    const exe = await alice.agent
      .post('/api/documents')
      .set('Origin', ORIGIN)
      .attach('file', Buffer.from('MZ\u0000\u0000'), 'report.pdf');
    expect(exe.status).toBe(415);
    expect((await alice.agent.get('/api/documents')).body).toEqual([]);
    expect(filesOnDisk(alice.id)).toBe(0);
  });

  it('reports a clear reason when a file has no readable text', async () => {
    const alice = await signUp('alice');
    const up = await uploadText(alice, 'empty.txt', '   \n\n  ');
    expect(up.status).toBe(201);
    const docs = await alice.agent.get('/api/documents');
    expect(docs.body[0].current).toBeNull();
    expect(docs.body[0].pending.status).toBe('failed');
    expect(docs.body[0].pending.error).toMatch(/no readable text/i);
  });

  it('enforces the per-user document limit', async () => {
    const alice = await signUp('alice');
    for (let i = 0; i < 5; i++) {
      const r = await uploadText(
        alice,
        `doc-${i}.txt`,
        `Document number ${i} talks about topic ${i}. `.repeat(8),
      );
      expect(r.status).toBe(201);
    }
    const over = await uploadText(
      alice,
      'doc-6.txt',
      'One more document over the limit. '.repeat(8),
    );
    expect(over.status).toBe(429);
  });
});
