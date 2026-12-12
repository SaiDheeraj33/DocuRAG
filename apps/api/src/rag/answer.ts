import type { CitationDto, MessageStatus, PassageDto, Segment } from '@docurag/shared';
import { ai, CapacityError, chatWithFailover, ProviderError } from '../ai';
import type { Usage } from '../ai';
import { withUser } from '../db/pool';
import { env } from '../env';
import { logger } from '../logger';
import { recordUsage } from '../usage';
import { CitationStreamParser, verifyQuote } from './citations';
import { checkNumbers } from './numbers';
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
export const UNAVAILABLE_TEXT =
  'The AI service is busy or not responding right now, so I could not answer. Please try again in a minute.';

const WHOLE_DOCUMENT_PASSAGES = 10;

export const toPassage = (c: Candidate, score?: number): PassageDto => ({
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

export interface SearchResult {
  /** Passages to give the model, best first. Empty when the gate declined. */
  passages: Candidate[];
  /** Everything that was considered, best first (for "closest passages" and the eval). */
  ranked: Candidate[];
  /** Best rerank score; null for whole-document questions, which are not reranked. */
  topScore: number | null;
  /** Best embedding similarity between the question and any passage. */
  topSimilarity: number | null;
  wholeDocument: boolean;
  /** True when the best passage is below the relevance threshold: do not answer. */
  belowGate: boolean;
}

/** What the reranker reads: the section path, unless the passage already opens with its heading. */
function rerankText(c: Candidate): string {
  const heading = c.sectionPath.split(' › ').pop() ?? '';
  return !c.sectionPath || (heading && c.content.startsWith(heading))
    ? c.content
    : `${c.sectionPath}\n${c.content}`;
}

type RecordUsage = (kind: 'embed' | 'rerank' | 'chat', usage: Usage) => void;

const ASK_WORD =
  '(?:what|how|which|who|whom|when|where|why|is|are|does|do|did|can|could|should|will|was|were)';
const PART_SPLIT = new RegExp(`(?:\\?\\s+|;\\s*|,?\\s+and\\s+(?=${ASK_WORD}\\b))`, 'i');

/**
 * "What notice must an employee give, and what notice ends the contract?"
 * asks two things that usually live in different documents. One search for the
 * whole sentence tends to find only one of them, so each part is also searched
 * on its own. Returns [] for an ordinary single question.
 */
export function questionParts(question: string): string[] {
  const parts = question
    .split(PART_SPLIT)
    .map((p) => p.trim().replace(/^and\s+/i, ''))
    .filter((p) => p.split(/\s+/).length >= 3);
  return parts.length > 1 ? parts.slice(0, 3) : [];
}

/**
 * Find the passages for a question: hybrid search, rerank, relevance gate.
 * Shared by the answer path and the evaluation harness, so the eval measures
 * exactly what production does.
 */
export async function searchPassages(
  ownerId: string,
  question: string,
  scope: string[] | null,
  record: RecordUsage = () => undefined,
): Promise<SearchResult> {
  const wholeDocument = isWholeDocumentQuestion(question);
  if (wholeDocument) {
    const passages = await withUser(ownerId, (db) =>
      representativeChunks(db, scope, WHOLE_DOCUMENT_PASSAGES),
    );
    return {
      passages,
      ranked: passages,
      topScore: null,
      topSimilarity: null,
      wholeDocument,
      belowGate: false,
    };
  }

  const queries = [question, ...questionParts(question)];
  const embedded = await ai.embedder.embed(queries);
  record('embed', embedded.usage);
  // One connection runs one query at a time, so the searches go in sequence.
  const perQuery = await withUser(ownerId, async (db) => {
    const lists: Candidate[][] = [];
    for (const [i, q] of queries.entries()) {
      lists.push(
        await hybridSearch(db, {
          vector: embedded.vectors[i]!,
          question: q,
          scope,
          limit: env.RETRIEVE_CANDIDATES,
        }),
      );
    }
    return lists;
  });
  // Merge, taking turns between the searches so every part is represented.
  const candidates: Candidate[] = [];
  const seen = new Map<string, Candidate>();
  for (let rank = 0; rank < env.RETRIEVE_CANDIDATES; rank++) {
    for (const list of perQuery) {
      const c = list[rank];
      if (!c) continue;
      const prior = seen.get(c.chunkId);
      if (prior) prior.similarity = Math.max(prior.similarity, c.similarity);
      else {
        seen.set(c.chunkId, c);
        candidates.push(c);
      }
    }
  }
  candidates.splice(env.RETRIEVE_CANDIDATES + 10 * (queries.length - 1));
  if (candidates.length === 0) {
    return {
      passages: [],
      ranked: [],
      topScore: 0,
      topSimilarity: 0,
      wholeDocument,
      belowGate: true,
    };
  }

  // Each passage is scored against every part of the question; it keeps its best score.
  const scores = new Array<number>(candidates.length).fill(0);
  const perQueryScores: number[][] = [];
  for (const q of queries) {
    const reranked = await ai.reranker.rerank(q, candidates.map(rerankText));
    record('rerank', reranked.usage);
    perQueryScores.push(reranked.scores);
    reranked.scores.forEach((s, i) => (scores[i] = Math.max(scores[i]!, s)));
  }
  const ranked = candidates
    .map((c, i) => ({ ...c, score: scores[i] ?? 0 }))
    .sort((a, b) => b.score - a.score);
  const topScore = ranked[0]?.score ?? 0;
  const topSimilarity = Math.max(...candidates.map((c) => c.similarity));
  if (belowRelevanceGate(topScore, topSimilarity)) {
    return { passages: [], ranked, topScore, topSimilarity, wholeDocument, belowGate: true };
  }

  // Keep the best few, dropping the long tail of barely-related passages.
  const passages = ranked
    .filter((c, i) => i < 3 || c.score >= topScore * 0.05)
    .slice(0, env.RERANK_KEEP);

  // Safety net for the reranker: the top two hits of the hybrid search always
  // go to the model. An exact match on a code or name ("M-042") is strong
  // evidence even when the cross-encoder scores its table row poorly.
  const include = (chunkId: string) => {
    if (!passages.some((p) => p.chunkId === chunkId)) {
      passages.push(ranked.find((r) => r.chunkId === chunkId)!);
    }
  };
  for (const list of perQuery) for (const c of list.slice(0, 2)) include(c.chunkId);
  // Each part of a multi-part question also gets its own two best passages, by
  // its own score: the part asked second must not lose out to the first.
  if (queries.length > 1) {
    for (const partScores of perQueryScores.slice(1)) {
      partScores
        .map((score, i) => ({ score, i }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 2)
        .forEach(({ i }) => include(candidates[i]!.chunkId));
    }
  }

  // A table split across passages: bring the next part along.
  const tables = passages.filter((p) => p.kind === 'table').slice(0, 2);
  const more = await withUser(ownerId, (db) => tableContinuations(db, tables));
  for (const m of more) if (!passages.some((p) => p.chunkId === m.chunkId)) passages.push(m);

  return { passages, ranked, topScore, topSimilarity, wholeDocument, belowGate: false };
}

/**
 * Should we decline before calling the model?
 *
 * The eval showed that the reranker orders passages well but its absolute
 * score is a poor yes/no signal: a correct table row scored 0.007 while an
 * unrelated question scored 0.89 against a table that merely had a "City"
 * column. Embedding similarity fails in different places. So the gate is
 * deliberately conservative and uses both: decline only when nothing is even
 * loosely similar, or when both signals are weak. Everything else goes to the
 * model, where the real safeguard applies: no verified quote, no answer.
 */
export function belowRelevanceGate(topScore: number, topSimilarity: number): boolean {
  if (topSimilarity < env.SIMILARITY_FLOOR) return true;
  return topScore < env.RERANK_MIN_SCORE && topSimilarity < env.SIMILARITY_MIN;
}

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
  let neurons = 0;
  const usage: RecordUsage = (kind, u) => {
    neurons += u.neurons;
    recordUsage(ownerId, kind, u).catch((err) => logger.warn({ err }, 'usage not recorded'));
  };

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
    meta: { ...meta, neurons, timings: { ...timings, total: Date.now() - started } },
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
        usage('chat', res.usage);
        const rewritten = res.text.trim().replace(/^["']|["']$/g, '');
        if (rewritten.length > 3 && rewritten.length < 600) question = rewritten;
      } catch (err) {
        if (!(err instanceof CapacityError || err instanceof ProviderError)) throw err;
        // Fall back to the question as typed.
      }
      mark('rewrite', t);
    }

    // 2. Search, rerank, and decide whether there is enough evidence to answer at all.
    input.onStatus?.('searching');
    let t = Date.now();
    const found = await searchPassages(ownerId, question, input.scope, usage);
    mark('search', t);
    if (found.ranked.length === 0) {
      return declined('not_found', NOT_FOUND_TEXT, [], { reason: 'no_candidates' });
    }
    if (found.belowGate) {
      // Offer nearby passages only if they are at least loosely related.
      const loosely = found.ranked.filter((c) => c.similarity >= env.SIMILARITY_FLOOR);
      return declined('not_found', NOT_FOUND_TEXT, loosely, {
        reason: 'below_relevance_gate',
        topScore: found.topScore,
        topSimilarity: found.topSimilarity,
      });
    }
    const { passages, topScore, wholeDocument } = found;

    // 3. Generate, parsing and checking citations as the text streams in.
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
        // A citation with no statement before it on its line ("* [2]") tells the
        // reader nothing. Show the quoted words as the statement instead.
        const last = segments[segments.length - 1];
        const lineSoFar =
          last?.type === 'text' ? (last.text.split('\n').pop() ?? '') : last ? 'x' : '';
        if (piece.quote && lineSoFar.replace(/^\s*(?:[*\-•]|\d{1,2}[.)])?\s*/, '').trim() === '') {
          const text = `“${piece.quote}” `;
          if (last?.type === 'text') last.text += text;
          else segments.push({ type: 'text', text });
          input.onText?.(text);
        }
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
        if (emitted) {
          throw new Error(`answer stream interrupted: ${(err as Error).message}`, { cause: err });
        }
        throw err;
      }
    });
    usage('chat', result.usage);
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

    if (refused) {
      return declined('not_found', NOT_FOUND_TEXT, passages, { ...meta, reason: 'model_declined' });
    }

    // An answer with no verified quote is not presented as an answer.
    if (!citations.some((c) => c.verified)) {
      return declined('not_found', NOT_FOUND_TEXT, passages, {
        ...meta,
        reason: 'no_verified_citation',
      });
    }

    // Tidy whitespace left around removed markers, and drop a NOT_FOUND marker
    // the model used for one part of an otherwise answered question.
    for (const s of segments) {
      if (s.type === 'text') {
        s.text = s.text
          .replace(new RegExp(`${NOT_FOUND}:?\\s*`, 'g'), '')
          .replace(/[ \t]+([.,;:!?])/g, '$1');
      }
    }
    // Every number in a cited sentence must appear in a passage it cites.
    checkNumbers(
      segments,
      citations,
      new Map(
        numbered.map((p) => [p.chunkId, `${p.documentTitle}\n${p.sectionPath}\n${p.content}`]),
      ),
    );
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
      meta: { ...meta, neurons, timings: { ...timings, total: Date.now() - started } },
    };
  } catch (err) {
    if (err instanceof CapacityError) {
      logger.warn({ err: err.message }, 'answer declined: no AI capacity');
      return declined('capacity', CAPACITY_TEXT, [], { reason: err.name });
    }
    if (err instanceof ProviderError) {
      // A rate limit or outage, not the daily allowance: say so, so users
      // retry in a minute instead of waiting until tomorrow.
      logger.warn({ err: err.message }, 'answer failed: AI service unavailable');
      return declined('error', UNAVAILABLE_TEXT, [], { reason: err.name });
    }
    throw err;
  }
}
