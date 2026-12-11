import type { CitationDto, MessageStatus, PassageDto, Segment } from '@docurag/shared';
import { ai, CapacityError, chatWithFailover, ProviderError } from '../ai';
import type { Usage } from '../ai';
import { withUser } from '../db/pool';
import { env } from '../env';
import { logger } from '../logger';
import { recordUsage } from '../usage';
import { CitationStreamParser, verifyQuote } from './citations';
import type { Piece } from './citations';
import { answerMessages, NOT_FOUND, rewriteMessages } from './prompt';
import {
  hybridSearch,
  isWholeDocumentQuestion,
  representativeChunks,
  tableContinuations,
} from './retrieve';
import type { Candidate } from './retrieve';

export interface AnswerInput {
  ownerId: string;
  question: string;
  /** Earlier turns of this conversation, oldest first. */
  history: { role: 'user' | 'assistant'; content: string }[];
  /** Limit the search to these documents; null means all of the user's documents. */
  scope: string[] | null;
  onStatus?: (stage: 'searching' | 'reading' | 'writing') => void;
  onText?: (text: string) => void;
  onCitation?: (citation: CitationDto) => void;
  signal?: AbortSignal;
}

export interface AnswerOutput {
  status: MessageStatus;
  content: string;
  segments: Segment[];
  citations: CitationDto[];
  /** Chunk ids of the closest passages, shown when the app declines to answer. */
  nearestChunkIds: string[];
  /** Retrieval trace for debugging and evaluation. Ids and numbers only. */
  meta: Record<string, unknown>;
}

export const NOT_FOUND_TEXT =
  "I couldn't find this in your documents. I only answer from what your documents say, so I won't guess.";
export const CAPACITY_TEXT =
  "Today's free AI capacity is used up, so I can't answer right now. Please try again after the daily reset.";

const WHOLE_DOCUMENT_PASSAGES = 10;

const toPassage = (c: Candidate, score?: number): PassageDto => ({
  chunkId: c.chunkId,
  documentId: c.documentId,
  documentTitle: c.documentTitle,
  pageStart: c.pageStart,
  pageEnd: c.pageEnd,
  sectionPath: c.sectionPath,
  kind: c.kind,
  content: c.content,
  score,
});

/**
 * Answer one question from the user's documents.
 *
 *   rewrite follow-up → embed → hybrid search → rerank → relevance gate →
 *   generate with required quotes → verify every quote in code
 *
 * Two independent safeguards stop a wrong answer: the gate declines before
 * the model is called when nothing relevant was found, and an answer with no
 * verified quote is never presented as an answer.
 */
export async function answerQuestion(input: AnswerInput): Promise<AnswerOutput> {
  const { ownerId } = input;
  const started = Date.now();
  const timings: Record<string, number> = {};
  const mark = (name: string, since: number) => (timings[name] = Date.now() - since);
  const usage = (kind: 'embed' | 'rerank' | 'chat', u: Usage) =>
    recordUsage(ownerId, kind, u).catch((err) => logger.warn({ err }, 'usage not recorded'));

  const declined = (
    status: MessageStatus,
    content: string,
    nearest: Candidate[] = [],
    meta: Record<string, unknown> = {},
  ): AnswerOutput => ({
    status,
    content,
    segments: [{ type: 'text', text: content }],
    citations: [],
    nearestChunkIds: nearest.slice(0, 3).map((c) => c.chunkId),
    meta: { ...meta, timings: { ...timings, total: Date.now() - started } },
  });

  try {
    // 1. Follow-ups ("what about the second one?") become standalone questions.
    let question = input.question;
    if (input.history.length > 0) {
      const t = Date.now();
      try {
        const res = await chatWithFailover((m) =>
          m.complete(rewriteMessages(input.history, input.question), {
            maxTokens: 150,
            signal: input.signal,
          }),
        );
        void usage('chat', res.usage);
        const rewritten = res.text.trim().replace(/^["']|["']$/g, '');
        if (rewritten.length > 3 && rewritten.length < 600) question = rewritten;
      } catch (err) {
        if (!(err instanceof CapacityError || err instanceof ProviderError)) throw err;
        // Fall back to the question as typed.
      }
      mark('rewrite', t);
    }

    // 2. Search.
    input.onStatus?.('searching');
    const wholeDocument = isWholeDocumentQuestion(question);
    let t = Date.now();
    let candidates: Candidate[];
    if (wholeDocument) {
      candidates = await withUser(ownerId, (db) =>
        representativeChunks(db, input.scope, WHOLE_DOCUMENT_PASSAGES),
      );
    } else {
      const embedded = await ai.embedder.embed([question]);
      void usage('embed', embedded.usage);
      candidates = await withUser(ownerId, (db) =>
        hybridSearch(db, {
          vector: embedded.vectors[0]!,
          question,
          scope: input.scope,
          limit: env.RETRIEVE_CANDIDATES,
        }),
      );
    }
    mark('search', t);
    if (candidates.length === 0)
      return declined('not_found', NOT_FOUND_TEXT, [], { reason: 'no_candidates' });

    // 3. Rerank, then decide whether there is enough evidence to answer at all.
    input.onStatus?.('reading');
    let passages = candidates;
    let topScore: number | null = null;
    if (!wholeDocument) {
      t = Date.now();
      const reranked = await ai.reranker.rerank(
        question,
        candidates.map((c) => (c.sectionPath ? `${c.sectionPath}\n${c.content}` : c.content)),
      );
      void usage('rerank', reranked.usage);
      mark('rerank', t);
      const scored = candidates
        .map((c, i) => ({ ...c, score: reranked.scores[i] ?? 0 }))
        .sort((a, b) => b.score - a.score);
      topScore = scored[0]?.score ?? 0;
      if (topScore < env.RERANK_MIN_SCORE) {
        // Offer nearby passages only if they are at least loosely related.
        const loosely = scored.filter((c) => c.score >= env.RERANK_MIN_SCORE * 0.25);
        return declined('not_found', NOT_FOUND_TEXT, loosely, {
          reason: 'below_relevance_gate',
          topScore,
          threshold: env.RERANK_MIN_SCORE,
        });
      }
      // Keep the best few, dropping the long tail of barely-related passages.
      passages = scored
        .filter((c, i) => i < 3 || c.score >= topScore! * 0.05)
        .slice(0, env.RERANK_KEEP);

      // A table split across passages: bring the next part along.
      const tables = passages.filter((p) => p.kind === 'table').slice(0, 2);
      const more = await withUser(ownerId, (db) => tableContinuations(db, tables));
      for (const m of more) if (!passages.some((p) => p.chunkId === m.chunkId)) passages.push(m);
    }

    // 4. Generate, parsing and checking citations as the text streams in.
    input.onStatus?.('writing');
    const numbered = passages.map((p, i) => ({ n: i + 1, ...p }));
    const messages = answerMessages(question, numbered);

    const segments: Segment[] = [];
    const citations: CitationDto[] = [];
    const parser = new CitationStreamParser();
    let emitted = false;

    const handle = (pieces: Piece[]) => {
      for (const piece of pieces) {
        if (piece.type === 'text') {
          const last = segments[segments.length - 1];
          if (last?.type === 'text') last.text += piece.text;
          else segments.push({ type: 'text', text: piece.text });
          input.onText?.(piece.text);
          emitted = true;
          continue;
        }
        // Find the passage the quote really comes from. Models sometimes copy
        // the right words but write the wrong passage number.
        const named = numbered.find((p) => p.n === piece.passage);
        const source =
          (named && piece.quote && verifyQuote(piece.quote, named.content) ? named : undefined) ??
          (piece.quote ? numbered.find((p) => verifyQuote(piece.quote, p.content)) : undefined);
        const shown = source ?? named;
        if (!shown) continue; // cites a passage number that was never given: drop it
        const citation: CitationDto = {
          n: citations.length + 1,
          chunkId: shown.chunkId,
          documentId: shown.documentId,
          documentTitle: shown.documentTitle,
          versionNo: shown.versionNo,
          uploadedAt: shown.uploadedAt,
          pageStart: shown.pageStart,
          pageEnd: shown.pageEnd,
          sectionPath: shown.sectionPath,
          quote: piece.quote,
          verified: Boolean(source),
        };
        citations.push(citation);
        segments.push({ type: 'cite', n: citation.n });
        input.onCitation?.(citation);
      }
    };

    // Hold back the first few characters until we know the reply is not NOT_FOUND.
    let head = '';
    let decided = false;
    let refused = false;
    const onDelta = (delta: string) => {
      if (refused) return;
      if (!decided) {
        head += delta;
        const trimmed = head.trimStart();
        if (trimmed.length < NOT_FOUND.length && NOT_FOUND.startsWith(trimmed)) return;
        decided = true;
        if (trimmed.startsWith(NOT_FOUND)) {
          refused = true;
          return;
        }
        handle(parser.push(head));
        return;
      }
      handle(parser.push(delta));
    };

    t = Date.now();
    const result = await chatWithFailover(async (model) => {
      try {
        return await model.stream(messages, onDelta, { maxTokens: 900, signal: input.signal });
      } catch (err) {
        // Once text has reached the user, switching models would stitch two
        // different answers together. Fail the answer instead.
        if (emitted)
          throw new Error(`answer stream interrupted: ${(err as Error).message}`, { cause: err });
        throw err;
      }
    });
    void usage('chat', result.usage);
    mark('generate', t);
    if (!decided && !refused) {
      if (head.trim().startsWith(NOT_FOUND) || head.trim() === '') refused = true;
      else handle(parser.push(head));
    }
    handle(parser.end());

    const meta = {
      model: result.usage.model,
      wholeDocument,
      topScore,
      passages: numbered.map((p) => ({ chunkId: p.chunkId, score: Number(p.score.toFixed(4)) })),
      tokens: { in: result.usage.tokensIn, out: result.usage.tokensOut },
      citations: { total: citations.length, verified: citations.filter((c) => c.verified).length },
    };

    if (refused)
      return declined('not_found', NOT_FOUND_TEXT, passages, { ...meta, reason: 'model_declined' });

    // An answer with no verified quote is not presented as an answer.
    if (!citations.some((c) => c.verified)) {
      return declined('not_found', NOT_FOUND_TEXT, passages, {
        ...meta,
        reason: 'no_verified_citation',
      });
    }

    // Tidy whitespace left around removed markers.
    for (const s of segments)
      if (s.type === 'text') s.text = s.text.replace(/[ \t]+([.,;:!?])/g, '$1');
    const content = segments
      .map((s) => (s.type === 'text' ? s.text : `[${s.n}]`))
      .join('')
      .trim();

    return {
      status: 'ok',
      content,
      segments,
      citations,
      nearestChunkIds: [],
      meta: { ...meta, timings: { ...timings, total: Date.now() - started } },
    };
  } catch (err) {
    if (err instanceof CapacityError || err instanceof ProviderError) {
      logger.warn({ err: err.message }, 'answer declined: no AI capacity');
      return declined('capacity', CAPACITY_TEXT, [], { reason: err.name });
    }
    throw err;
  }
}

export { toPassage };
