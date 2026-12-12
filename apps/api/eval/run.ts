/**
 * Evaluation harness.
 *
 *   npm run eval                    full run: retrieval + answers (uses real AI quota)
 *   npm run eval -- --retrieval     retrieval and the relevance gate only (cheap)
 *   npm run eval -- --label tuned   name the report
 *
 * It creates a throwaway user, ingests the generated corpus through the real
 * pipeline, asks every question through the real answer path, grades the
 * results, writes a report to eval/reports/, and deletes the user.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ai } from '../src/ai';
import { migrate } from '../src/db/migrate';
import { pool, withUser } from '../src/db/pool';
import { env } from '../src/env';
import { MIME } from '../src/ingest/parse';
import { ingestVersion } from '../src/ingest/pipeline';
import { answerQuestion, searchPassages } from '../src/rag/answer';
import { verifyQuote } from '../src/rag/citations';
import { encryptFile } from '../src/storage/crypto';
import { fileStore } from '../src/storage/fileStore';
import { neuronsUsedToday } from '../src/usage';
import { buildDocuments } from './documents';
import type { EvalDocument } from './documents';
import { QUESTIONS } from './questions';
import type { EvalQuestion } from './questions';

const args = process.argv.slice(2);
const retrievalOnly = args.includes('--retrieval');
// --only id1,id2 asks just those questions (the corpus is still built in full).
const only = args.includes('--only') ? new Set(args[args.indexOf('--only') + 1]!.split(',')) : null;
const selected = (q: EvalQuestion) => !only || only.has(q.id);
const label = args.includes('--label')
  ? args[args.indexOf('--label') + 1]!
  : retrievalOnly
    ? 'retrieval'
    : 'full';

const userId = `eval-${randomUUID()}`;
const keys: string[] = [];

async function upload(doc: EvalDocument, replaces?: string): Promise<string> {
  const versionId = randomUUID();
  const storageKey = `${userId}/${versionId}`;
  const { blob, wrappedKey } = encryptFile(doc.data);
  await fileStore.put(storageKey, blob);
  keys.push(storageKey);
  const documentId = await withUser(userId, async (db) => {
    let docId = replaces;
    let versionNo = 1;
    if (docId) {
      const { rows } = await db.query<{ n: number }>(
        'select coalesce(max(version_no), 0) + 1 as n from document_versions where document_id = $1',
        [docId],
      );
      versionNo = rows[0]!.n;
    } else {
      const title = doc.filename.replace(/\.pdf$/, '');
      const { rows } = await db.query<{ id: string }>(
        'insert into documents (owner_id, title) values ($1, $2) returning id',
        [userId, title],
      );
      docId = rows[0]!.id;
    }
    await db.query(
      `insert into document_versions (id, document_id, owner_id, version_no, filename, mime, bytes, sha256, status, storage_key, wrapped_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'processing', $9, $10)`,
      [
        versionId,
        docId,
        userId,
        versionNo,
        doc.filename,
        MIME.pdf,
        doc.data.length,
        createHash('sha256').update(doc.data).digest('hex'),
        storageKey,
        wrappedKey,
      ],
    );
    return docId!;
  });
  await ingestVersion(userId, versionId);
  return documentId;
}

interface Result {
  q: EvalQuestion;
  topScore: number | null;
  topSimilarity: number | null;
  stoppedAtGate: boolean;
  /** Rank (1-based) of the first passage holding the evidence, among those given to the model. */
  evidenceRank: number | null;
  status?: string;
  content?: string;
  citations?: number;
  verified?: number;
  /** Numbers the answer states that no cited passage contains. */
  flaggedNumbers?: string[];
  correct?: boolean;
  why?: string;
  ms?: number;
  neurons?: number;
}

const has = (text: string, needle: string) => text.toLowerCase().includes(needle.toLowerCase());

function grade(
  q: EvalQuestion,
  status: string,
  content: string,
): { correct: boolean; why: string } {
  if (!q.answerable) {
    return status === 'not_found'
      ? { correct: true, why: '' }
      : { correct: false, why: 'answered a question the documents cannot answer' };
  }
  if (status !== 'ok') return { correct: false, why: `declined (${status})` };
  for (const m of q.mustContain ?? [])
    if (!has(content, m)) return { correct: false, why: `missing "${m}"` };
  if (q.anyOf && !q.anyOf.some((m) => has(content, m)))
    return { correct: false, why: `none of ${q.anyOf.join(' / ')}` };
  for (const group of q.eachOf ?? [])
    if (!group.some((m) => has(content, m)))
      return { correct: false, why: `none of ${group.join(' / ')}` };
  for (const m of q.mustNotContain ?? [])
    if (has(content, m)) return { correct: false, why: `contains "${m}"` };
  return { correct: true, why: '' };
}

async function ask(q: EvalQuestion, docIds: Record<string, string>): Promise<Result> {
  const scope = q.scopeTo ? [docIds[q.scopeTo]!] : null;
  // Follow-ups are rewritten inside answerQuestion; for retrieval scoring use a standalone form.
  const standalone = q.history ? `${q.history[0]!.content} ${q.question}` : q.question;
  const found = await searchPassages(userId, standalone, scope);
  const rank = q.evidence ? found.passages.findIndex((p) => has(p.content, q.evidence!)) : -1;
  const result: Result = {
    q,
    topScore: found.topScore,
    topSimilarity: found.topSimilarity,
    stoppedAtGate: found.belowGate,
    evidenceRank: rank >= 0 ? rank + 1 : null,
  };
  if (retrievalOnly) return result;

  const started = Date.now();
  const answer = await answerQuestion({
    ownerId: userId,
    question: q.question,
    history: q.history ?? [],
    scope,
  });
  result.ms = Date.now() - started;
  result.status = answer.status;
  result.content = answer.content;
  result.citations = answer.citations.length;
  result.verified = answer.citations.filter((c) => c.verified).length;
  result.flaggedNumbers = [...new Set(answer.citations.flatMap((c) => c.unsupportedNumbers ?? []))];
  result.neurons = Number((answer.meta.neurons as number | undefined) ?? 0);
  Object.assign(result, grade(q, answer.status, answer.content));
  if (answer.meta.reason && !result.correct)
    result.why = `${result.why} — ${String(answer.meta.reason)}`;
  return result;
}

const pct = (n: number, d: number) =>
  d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(0)}% (${n}/${d})`;
const median = (xs: number[]) =>
  xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0;

function report(
  results: Result[],
  extra: { ingest: string[]; neuronsBefore: number; neuronsAfter: number; quoteFuzz: string },
): string {
  const answerable = results.filter((r) => r.q.answerable);
  const unanswerable = results.filter((r) => !r.q.answerable);
  const withEvidence = answerable.filter((r) => r.q.evidence);
  const lines: string[] = [];
  lines.push(`# Evaluation report: ${label}`);
  lines.push('');
  lines.push(`- Date: ${new Date().toISOString().slice(0, 10)}`);
  lines.push(
    `- Answer model: ${retrievalOnly ? '(not called)' : ai.chat.map((m) => m.id).join(' → ')}`,
  );
  lines.push(`- Embeddings: ${ai.embedder.model} · Reranker: ${ai.reranker.model}`);
  lines.push(`- Settings: candidates ${env.RETRIEVE_CANDIDATES}, passages kept ${env.RERANK_KEEP}`);
  lines.push(
    `- Questions: ${results.length} (${answerable.length} answerable, ${unanswerable.length} unanswerable)`,
  );
  lines.push('');
  lines.push('## Retrieval');
  lines.push('');
  lines.push(
    `- Evidence passage reached the model: **${pct(withEvidence.filter((r) => r.evidenceRank !== null).length, withEvidence.length)}**`,
  );
  lines.push(
    `- Evidence passage ranked first: ${pct(withEvidence.filter((r) => r.evidenceRank === 1).length, withEvidence.length)}`,
  );
  lines.push('');
  lines.push('Relevance gate (declines before the model is called):');
  lines.push('');
  lines.push(
    `- Unanswerable questions stopped at the gate: ${pct(unanswerable.filter((r) => r.stoppedAtGate).length, unanswerable.length)}. The rest go to the model, which must decline.`,
  );
  lines.push(
    `- Answerable questions wrongly stopped at the gate: **${pct(answerable.filter((r) => r.stoppedAtGate).length, answerable.length)}**`,
  );
  lines.push(
    `- Gate settings: rerank < ${env.RERANK_MIN_SCORE} and similarity < ${env.SIMILARITY_MIN}, or similarity < ${env.SIMILARITY_FLOOR}. These were chosen on this same question set, so treat them as a starting point, not a validated result.`,
  );
  lines.push('');

  if (!retrievalOnly) {
    const correct = results.filter((r) => r.correct);
    const answered = answerable.filter((r) => r.status === 'ok');
    const allCitations = results.reduce((n, r) => n + (r.citations ?? 0), 0);
    const allVerified = results.reduce((n, r) => n + (r.verified ?? 0), 0);
    lines.push('## Answers');
    lines.push('');
    lines.push(`- Correct overall: **${pct(correct.length, results.length)}**`);
    lines.push(
      `- Answerable questions answered correctly: **${pct(answerable.filter((r) => r.correct).length, answerable.length)}**`,
    );
    lines.push(
      `- Unanswerable questions correctly declined: **${pct(unanswerable.filter((r) => r.correct).length, unanswerable.length)}**`,
    );
    lines.push(
      `- Wrong answers given (answered, but incorrect): **${answered.filter((r) => !r.correct).length + unanswerable.filter((r) => !r.correct).length}**`,
    );
    lines.push(
      `- Answerable questions wrongly declined: ${answerable.filter((r) => r.status !== 'ok').length}`,
    );
    lines.push(
      `- Citations verified against the source by code: ${pct(allVerified, allCitations)}`,
    );
    const flagged = results.filter((r) => r.flaggedNumbers?.length);
    const answeredOk = results.filter((r) => r.status === 'ok');
    lines.push(
      `- Answers with a number flagged as not in its cited source: ${flagged.length} of ${answeredOk.length} (expected on ${flagged.filter((r) => r.q.expectsNumberFlag).length} calculation ${flagged.filter((r) => r.q.expectsNumberFlag).length === 1 ? 'question' : 'questions'}; the rest are listed below)`,
    );
    lines.push(
      `- Median time to a complete answer: ${(median(results.map((r) => r.ms ?? 0)) / 1000).toFixed(1)} s`,
    );
    lines.push(
      `- Free allowance used by this run: ${(extra.neuronsAfter - extra.neuronsBefore).toFixed(0)} of 10,000 daily neurons`,
    );
    lines.push('');
    lines.push('By question type:');
    lines.push('');
    lines.push('| Type | Correct |');
    lines.push('| --- | --- |');
    for (const type of [...new Set(results.map((r) => r.q.type))]) {
      const of = results.filter((r) => r.q.type === type);
      lines.push(`| ${type} | ${pct(of.filter((r) => r.correct).length, of.length)} |`);
    }
    lines.push('');
  }

  lines.push('## Checks');
  lines.push('');
  for (const line of extra.ingest) lines.push(`- ${line}`);
  lines.push(`- ${extra.quoteFuzz}`);
  lines.push('');
  lines.push('## Every question');
  lines.push('');
  lines.push(
    retrievalOnly
      ? '| id | type | rerank | similarity | gate | evidence rank |'
      : '| id | type | result | rerank | similarity | gate | evidence rank | citations | note |',
  );
  lines.push(
    retrievalOnly
      ? '| --- | --- | --- | --- | --- | --- |'
      : '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const r of results) {
    const score = r.topScore === null ? '-' : r.topScore.toFixed(3);
    const rank = r.q.evidence ? (r.evidenceRank ?? 'missed') : '-';
    const sim = r.topSimilarity === null ? '-' : r.topSimilarity.toFixed(3);
    const gate = r.stoppedAtGate ? 'stopped' : 'passed';
    if (retrievalOnly)
      lines.push(`| ${r.q.id} | ${r.q.type} | ${score} | ${sim} | ${gate} | ${rank} |`);
    else
      lines.push(
        `| ${r.q.id} | ${r.q.type} | ${r.correct ? 'pass' : '**FAIL**'} | ${score} | ${sim} | ${gate} | ${rank} | ${r.verified ?? 0}/${r.citations ?? 0} | ${r.why ?? ''} |`,
      );
  }
  lines.push('');
  if (!retrievalOnly) {
    const flagged = results.filter((r) => r.flaggedNumbers?.length);
    if (flagged.length) {
      lines.push('## Number flags in full');
      lines.push('');
      lines.push(
        'Each answer below states a number that none of its cited passages contains. On a calculation question that is the check working; on any other it is either a false alarm or a wrong number.',
      );
      lines.push('');
      for (const r of flagged) {
        lines.push(
          `- **${r.q.id}**${r.q.expectsNumberFlag ? ' (calculation)' : ''}: flagged ${r.flaggedNumbers!.join(', ')}. Answer: ${(r.content ?? '').replace(/\s+/g, ' ').slice(0, 400)}`,
        );
      }
      lines.push('');
    }
    const failed = results.filter((r) => !r.correct);
    if (failed.length) {
      lines.push('## Failures in full');
      lines.push('');
      for (const r of failed) {
        lines.push(`**${r.q.id}** (${r.q.type}): ${r.q.question}`);
        lines.push('');
        lines.push(`> ${(r.content ?? '').replace(/\n/g, '\n> ')}`);
        lines.push('');
        lines.push(`Reason: ${r.why}`);
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  await migrate();
  await pool.query(
    'insert into "user" (id, name, email, "emailVerified") values ($1, $2, $3, false)',
    [userId, 'Eval', `${userId}@eval.invalid`],
  );
  const neuronsBefore = await neuronsUsedToday();
  const docs = await buildDocuments();
  const ingest: string[] = [];
  const results: Result[] = [];

  try {
    console.log('Ingesting the corpus…');
    const ids: Record<string, string> = {};
    for (const key of ['contractV1', 'handbook', 'manual', 'report', 'vendor'])
      ids[key] = await upload(docs[key]!);

    // A scan has no text layer: it must fail with a clear reason, not index nothing silently.
    try {
      await upload(docs.scanned!);
      ingest.push('**FAIL** scanned PDF: was accepted');
    } catch (err) {
      ingest.push(
        `Scanned PDF rejected with a readable reason: pass ("${String((err as { userMessage?: string }).userMessage ?? err).slice(0, 80)}…")`,
      );
    }

    const stats = await withUser(userId, (db) =>
      db.query<{ title: string; chunks: string; tables: string }>(
        `select d.title, count(*) as chunks, count(*) filter (where c.kind = 'table') as tables
         from chunks c join documents d on d.id = c.document_id group by d.title order by d.title`,
      ),
    );
    ingest.push(
      `Corpus: ${stats.rows.map((r) => `${r.title} (${r.chunks} passages, ${r.tables} from tables)`).join('; ')}`,
    );

    console.log('Asking questions (before the contract is replaced)…');
    for (const q of QUESTIONS.filter((x) => x.phase === 'before-replace' && selected(x))) {
      results.push(await ask(q, ids));
      process.stdout.write('.');
    }

    // Replace the contract with version 2, then check nothing of version 1 is left.
    await upload(docs.contractV2!, ids.contractV1);
    const leftovers = await withUser(userId, (db) =>
      db.query<{ n: string }>(
        `select count(*) as n from chunks where document_id = $1 and (content like '%thirty (30) days written%' or content like '%EUR 4,000%')`,
        [ids.contractV1],
      ),
    );
    ingest.push(
      Number(leftovers.rows[0]!.n) === 0
        ? 'After replacing the contract, no passage of version 1 remains searchable: pass'
        : `**FAIL** ${leftovers.rows[0]!.n} passages of version 1 are still searchable`,
    );

    console.log('\nAsking questions (after)…');
    for (const q of QUESTIONS.filter((x) => x.phase !== 'before-replace' && selected(x))) {
      results.push(await ask(q, ids));
      process.stdout.write('.');
    }
    console.log('');

    // The verifier must reject altered quotes: change one digit in real passages and re-check.
    const sample = await withUser(userId, (db) =>
      db.query<{ content: string }>(
        "select content from chunks where content ~ '[0-9]' order by ord limit 40",
      ),
    );
    let accepted = 0;
    let rejected = 0;
    for (const { content } of sample.rows) {
      const m = /[^\n]{0,30}\d[^\n]{0,30}/.exec(content);
      if (!m) continue;
      const quote = m[0];
      if (verifyQuote(quote, content)) accepted += 1;
      const tampered = quote.replace(/\d/, (d) => String((Number(d) + 1) % 10));
      if (!verifyQuote(tampered, content)) rejected += 1;
    }
    const quoteFuzz = `Quote checker on ${sample.rows.length} real passages: accepted ${accepted} true quotes, rejected ${rejected} quotes with one digit changed`;

    const text = report(results, {
      ingest,
      neuronsBefore,
      neuronsAfter: await neuronsUsedToday(),
      quoteFuzz,
    });
    const dir = path.resolve(import.meta.dirname, 'reports');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}-${label}.md`);
    writeFileSync(file, text);
    console.log(text.split('## Every question')[0]);
    console.log(`Report written to ${path.relative(process.cwd(), file)}`);
  } finally {
    // Leave nothing behind: the user row cascades to every table.
    await pool.query('delete from "user" where id = $1', [userId]);
    await Promise.allSettled(keys.map((k) => fileStore.delete(k)));
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
