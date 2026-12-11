import type { Db } from '../db/pool';
import { toVector } from '../db/pool';

export interface Candidate {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  uploadedAt: string;
  ord: number;
  pageStart: number;
  pageEnd: number;
  sectionPath: string;
  kind: 'text' | 'table';
  content: string;
  score: number;
  /** Cosine similarity between the question and this passage (0 when not computed). */
  similarity: number;
}

const STOPWORDS = new Set(
  `a about above after again all am an and any are as at be because been before being below between both but by can did do
does doing down during each few for from further had has have having he her here hers him his how i if in into is it its
just me more most my no nor not now of off on once only or other our ours out over own same she should so some such than
that the their theirs them then there these they this those through to too under until up very was we were what when
where which while who whom why will with would you your yours tell give show find list please document documents file say says`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Build an OR-query for Postgres full-text search from a natural-language
 * question. Terms are OR-ed because `plainto_tsquery` ANDs them, and a whole
 * question ANDed together matches almost nothing. Ranking sorts out relevance.
 * Only letters and digits reach the query, so user text cannot inject operators.
 */
export function buildTsQuery(question: string): string | null {
  const terms = new Set<string>();
  for (const raw of question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (raw.length < 2 && !/\d/.test(raw)) continue;
    if (STOPWORDS.has(raw)) continue;
    terms.add(raw);
    if (terms.size >= 24) break;
  }
  return terms.size ? [...terms].join(' | ') : null;
}

const SELECT = `
  c.id as "chunkId", c.document_id as "documentId", d.title as "documentTitle",
  c.version_id as "versionId", v.version_no as "versionNo", v.created_at as "uploadedAt",
  c.ord, c.page_start as "pageStart", c.page_end as "pageEnd",
  c.section_path as "sectionPath", c.kind, c.content`;

interface Row extends Omit<Candidate, 'uploadedAt' | 'score' | 'similarity'> {
  uploadedAt: Date;
  score: string | number;
  similarity: string | number;
}

const toCandidate = (r: Row): Candidate => ({
  ...r,
  uploadedAt: r.uploadedAt.toISOString(),
  score: Number(r.score),
  similarity: Number(r.similarity),
});

/**
 * Hybrid search: nearest passages by meaning (embedding) and by wording
 * (keywords), merged with reciprocal rank fusion.
 *
 * Scope is enforced three ways: row-level security limits rows to the current
 * user; the join on `documents.current_version_id` limits them to the version
 * each document currently answers from; and `scope` optionally limits them to
 * chosen documents.
 *
 * The vector search is an exact scan on purpose. It only ever looks at one
 * user's passages, which is a small set, so it is fast and cannot miss a match
 * the way an approximate index can when it is filtered down to a small tenant.
 */
export async function hybridSearch(
  db: Db,
  opts: { vector: number[]; question: string; scope: string[] | null; limit: number },
): Promise<Candidate[]> {
  const { rows } = await db.query<Row>(
    `
    with active as materialized (
      select c.id, c.embedding, c.tsv_en, c.tsv_simple
      from chunks c
      join documents d on d.current_version_id = c.version_id
      where ($3::uuid[] is null or c.document_id = any($3))
    ),
    vec as (
      select id, row_number() over (order by embedding <=> $1::vector) as r
      from active
      order by embedding <=> $1::vector
      limit $4
    ),
    kw as (
      select id, row_number() over (order by rank desc) as r
      from (
        select a.id,
               ts_rank_cd(a.tsv_en, to_tsquery('english', $2)) + ts_rank_cd(a.tsv_simple, to_tsquery('simple', $2)) as rank
        from active a
        where $2::text is not null
          and (a.tsv_en @@ to_tsquery('english', $2) or a.tsv_simple @@ to_tsquery('simple', $2))
        order by rank desc
        limit $4
      ) ranked
    ),
    fused as (
      select id, sum(1.0 / (60 + r)) as score
      from (select id, r from vec union all select id, r from kw) hits
      group by id
    )
    select ${SELECT}, f.score, 1 - (c.embedding <=> $1::vector) as similarity
    from fused f
    join chunks c on c.id = f.id
    join documents d on d.id = c.document_id
    join document_versions v on v.id = c.version_id
    order by f.score desc
    limit $4
    `,
    [toVector(opts.vector), buildTsQuery(opts.question), opts.scope, opts.limit],
  );
  return rows.map(toCandidate);
}

/**
 * Passages spread evenly through the documents in scope, in reading order.
 * Used for whole-document questions ("summarise this"), where the passages
 * most similar to the question are not the ones that describe the document.
 */
export async function representativeChunks(
  db: Db,
  scope: string[] | null,
  limit: number,
): Promise<Candidate[]> {
  const { rows } = await db.query<Row>(
    `
    with ranked as (
      select c.id,
             row_number() over (partition by c.version_id order by c.ord) as rn,
             count(*) over (partition by c.version_id) as total,
             count(*) over () as grand_total
      from chunks c
      join documents d on d.current_version_id = c.version_id
      where c.kind = 'text' and ($1::uuid[] is null or c.document_id = any($1))
    ),
    picked as (
      -- every k-th passage, where k spreads the limit across everything in scope
      select id from ranked
      where (rn - 1) % greatest(1, ceil(grand_total::numeric / $2)::int) = 0
      limit $2
    )
    select ${SELECT}, 0 as score, 0 as similarity
    from picked p
    join chunks c on c.id = p.id
    join documents d on d.id = c.document_id
    join document_versions v on v.id = c.version_id
    order by d.title, c.ord
    `,
    [scope, limit],
  );
  return rows.map(toCandidate);
}

/** The passage that directly follows each given table passage, when it continues the same table. */
export async function tableContinuations(db: Db, tables: Candidate[]): Promise<Candidate[]> {
  if (tables.length === 0) return [];
  const { rows } = await db.query<Row>(
    `
    select ${SELECT}, 0 as score, 0 as similarity
    from chunks c
    join documents d on d.id = c.document_id
    join document_versions v on v.id = c.version_id
    join unnest($1::uuid[], $2::int[]) as want(version_id, ord) on c.version_id = want.version_id and c.ord = want.ord
    where c.kind = 'table'
    `,
    [tables.map((t) => t.versionId), tables.map((t) => t.ord + 1)],
  );
  return rows.map(toCandidate);
}

const WHOLE_DOCUMENT =
  /\b(summar(y|ise|ize|ies)|overview|tl;?dr|key (points|takeaways)|main (points|topics|ideas)|what (is|are) (this|these|the) (document|documents|file|files|report|contract|paper|policy|pdf)s? about|what does (this|the) (document|file|report|contract|paper|policy|pdf) (say|cover|contain))\b/i;

export function isWholeDocumentQuestion(question: string): boolean {
  return WHOLE_DOCUMENT.test(question);
}
