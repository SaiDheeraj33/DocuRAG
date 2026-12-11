import type { OverviewDto } from '@docurag/shared';
import { z } from 'zod';
import { chatWithFailover } from '../ai';
import type { Usage } from '../ai';
import { overviewMessages } from '../rag/prompt';
import type { ChunkDraft } from './chunker';
import type { Block } from './layout';

const strings = z.array(z.string()).catch([]);
const schema = z.object({
  summary: z.string().min(1),
  docType: z.string().catch('document'),
  keyPoints: strings,
  parties: strings,
  dates: strings,
  amounts: strings,
  suggestedQuestions: strings,
});

const EXCERPT_CHARS = 7000;

/** Beginning, middle and end of the document, so the overview is not just the cover page. */
function excerpt(chunks: ChunkDraft[]): string {
  const all = chunks.map((c) => c.content).join('\n\n');
  if (all.length <= EXCERPT_CHARS) return all;
  const head = all.slice(0, 4000);
  const mid = all.slice(Math.floor(all.length / 2) - 750, Math.floor(all.length / 2) + 750);
  const tail = all.slice(-1500);
  return `${head}\n\n[...]\n\n${mid}\n\n[...]\n\n${tail}`;
}

export function outlineOf(blocks: Block[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const b of blocks) {
    if (b.type !== 'heading' || b.level > 2 || seen.has(b.text)) continue;
    seen.add(b.text);
    out.push(b.text);
    if (out.length >= 40) break;
  }
  return out;
}

/**
 * The "what is in this document" card. Best-effort: if the model is out of
 * capacity or returns something unusable, the document is still fully
 * searchable and simply has no card.
 */
export async function generateOverview(
  title: string,
  blocks: Block[],
  chunks: ChunkDraft[],
): Promise<{ overview: OverviewDto; usage: Usage } | null> {
  const outline = outlineOf(blocks);
  const res = await chatWithFailover((m) =>
    m.complete(overviewMessages(title, outline, excerpt(chunks)), { maxTokens: 700 }),
  );
  const start = res.text.indexOf('{');
  const end = res.text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(res.text.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return null;
  const clip = (xs: string[], n: number) =>
    xs
      .map((x) => x.trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, n);
  return {
    usage: res.usage,
    overview: {
      summary: parsed.data.summary.trim().slice(0, 1500),
      docType: parsed.data.docType.trim().slice(0, 40) || 'document',
      keyPoints: clip(parsed.data.keyPoints, 6),
      parties: clip(parsed.data.parties, 8),
      dates: clip(parsed.data.dates, 8),
      amounts: clip(parsed.data.amounts, 8),
      suggestedQuestions: clip(parsed.data.suggestedQuestions, 4),
      outline,
    },
  };
}
