import { splitHeader, tableToMarkdown } from './layout';
import type { Block } from './layout';

export interface ChunkDraft {
  content: string;
  pageStart: number;
  pageEnd: number;
  sectionPath: string;
  kind: 'text' | 'table';
}

/**
 * Sizes are in characters (about 4 per token). The ceiling comes from the
 * reranker, which reads roughly 512 tokens of question + passage: a passage
 * longer than that would be judged on its first part only.
 */
export const TARGET_CHARS = 1100;
export const MAX_CHARS = 1500;
const MIN_CHARS = 220;
/**
 * Tables get a lower ceiling. Digits and separators cost far more tokens per
 * character than prose, so a 1,500-character table overflows the reranker's
 * window and its later rows are never seen. Measured in the eval: store rows
 * near the end of a long table passage were scored as irrelevant.
 */
export const TABLE_MAX_CHARS = 800;

function splitLongText(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const sentences = text.split(/(?<=[.!?;])\s+/);
  const parts: string[] = [];
  let cur = '';
  const pushHard = (s: string) => {
    for (let i = 0; i < s.length; i += MAX_CHARS) parts.push(s.slice(i, i + MAX_CHARS));
  };
  for (const s of sentences) {
    if (s.length > MAX_CHARS) {
      if (cur) parts.push(cur);
      cur = '';
      pushHard(s);
    } else if (cur.length + s.length + 1 > TARGET_CHARS && cur) {
      parts.push(cur);
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * Pack blocks into passages.
 *  - A passage never crosses a section boundary.
 *  - A table is never cut through a row. A long table becomes several
 *    passages, each repeating the header row so every part is self-describing.
 *  - A short caption directly above a table travels with the table.
 */
export function chunkBlocks(blocks: Block[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  const path: { level: number; text: string }[] = [];
  const sectionPath = () => path.map((p) => p.text).join(' › ');

  let buf: { text: string; page: number }[] = [];
  let bufLen = 0;

  const flush = () => {
    if (buf.length === 0) return;
    const content = buf.map((b) => b.text).join('\n');
    const draft: ChunkDraft = {
      content,
      pageStart: buf[0]!.page,
      pageEnd: buf[buf.length - 1]!.page,
      sectionPath: sectionPath(),
      kind: 'text',
    };
    const prev = chunks[chunks.length - 1];
    // Avoid orphan fragments: fold a tiny tail into the previous passage of the same section.
    if (
      content.length < MIN_CHARS &&
      prev &&
      prev.kind === 'text' &&
      prev.sectionPath === draft.sectionPath &&
      prev.content.length + content.length <= MAX_CHARS
    ) {
      prev.content += `\n${content}`;
      prev.pageEnd = draft.pageEnd;
    } else {
      chunks.push(draft);
    }
    buf = [];
    bufLen = 0;
  };

  const add = (text: string, page: number) => {
    for (const part of splitLongText(text)) {
      if (bufLen + part.length > MAX_CHARS || (bufLen >= TARGET_CHARS && buf.length > 0)) flush();
      buf.push({ text: part, page });
      bufLen += part.length + 1;
    }
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      flush();
      while (path.length && path[path.length - 1]!.level >= block.level) path.pop();
      path.push({ level: block.level, text: block.text });
      // The heading opens the next passage so the passage reads naturally on its own.
      buf.push({ text: block.text, page: block.page });
      bufLen += block.text.length + 1;
      continue;
    }

    if (block.type === 'para') {
      add(block.text, block.page);
      continue;
    }

    // Table.
    let caption = '';
    const last = buf[buf.length - 1];
    if (last && last.text.length <= 160 && /^(table|exhibit|figure|schedule)\b/i.test(last.text)) {
      caption = last.text;
      buf.pop();
      bufLen -= last.text.length + 1;
    }
    flush();

    const { header, body } = splitHeader(block.rows);
    const prefix = caption ? `${caption}\n` : '';
    const headerLen = header ? tableToMarkdown([], header).length : 0;
    let group: string[][] = [];
    let groupLen = 0;
    const emit = () => {
      if (group.length === 0) return;
      chunks.push({
        content: prefix + tableToMarkdown(group, header),
        pageStart: block.page,
        pageEnd: block.page,
        sectionPath: sectionPath(),
        kind: 'table',
      });
      group = [];
      groupLen = 0;
    };
    for (const row of body) {
      const rowLen = row.join(' | ').length + 4;
      if (group.length > 0 && prefix.length + headerLen + groupLen + rowLen > TABLE_MAX_CHARS)
        emit();
      group.push(row);
      groupLen += rowLen;
    }
    emit();
  }
  flush();

  return mergeFragments(chunks.filter((c) => c.content.trim().length > 0));
}

/**
 * Stray fragments (a lone superscript, a figure label, a one-line section) make
 * poor search results. Fold each into a neighbouring passage of the same
 * section, and drop the ones that are too short to mean anything.
 */
function mergeFragments(chunks: ChunkDraft[]): ChunkDraft[] {
  const out: ChunkDraft[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    if (c.kind === 'table' || c.content.length >= MIN_CHARS) {
      out.push(c);
      continue;
    }
    const next = chunks[i + 1];
    const prev = out[out.length - 1];
    if (
      next &&
      next.kind === 'text' &&
      next.sectionPath.startsWith(c.sectionPath) &&
      next.content.length + c.content.length <= MAX_CHARS
    ) {
      next.content = `${c.content}\n${next.content}`;
      next.pageStart = c.pageStart;
    } else if (
      prev &&
      prev.kind === 'text' &&
      prev.sectionPath === c.sectionPath &&
      prev.content.length + c.content.length <= MAX_CHARS
    ) {
      prev.content += `\n${c.content}`;
      prev.pageEnd = c.pageEnd;
    } else if (c.content.length >= 40) {
      out.push(c);
    }
  }
  return out;
}

/**
 * Text that is embedded and keyword-indexed for a passage. The document title
 * and section path go in front, so a passage that only says "the notice period
 * is 30 days" still knows which contract and clause it belongs to.
 */
export function searchText(
  title: string,
  chunk: Pick<ChunkDraft, 'content' | 'sectionPath'>,
): string {
  const header = chunk.sectionPath ? `${title} — ${chunk.sectionPath}` : title;
  return `${header}\n\n${chunk.content}`;
}
