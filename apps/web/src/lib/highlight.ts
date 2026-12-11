/**
 * Locate a quote inside source text for highlighting. Mirrors the server's
 * matching rules (apps/api/src/rag/citations.ts): compare letters and digits
 * only, so spacing, punctuation style and table pipes do not matter, then map
 * the match back to positions in the original text.
 */

const isWordChar = (ch: string) => /[\p{L}\p{N}]/u.test(ch);

interface Squashed {
  text: string;
  /** For each character of `text`, its index in the original string. */
  map: number[];
}

function squash(input: string): Squashed {
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (!isWordChar(ch)) continue;
    const folded = ch.normalize('NFKC').toLowerCase();
    for (const c of folded) {
      if (!isWordChar(c)) continue;
      text += c;
      map.push(i);
    }
  }
  return { text, map };
}

const quoteParts = (quote: string) =>
  quote
    .split(/\s*(?:\.{3,}|…)\s*/)
    .map((p) => squash(p).text)
    .filter((p) => p.length > 0);

/** Character ranges [start, end) of `source` covered by the quote, or [] when it is not there. */
export function findQuote(source: string, quote: string): [number, number][] {
  const hay = squash(source);
  const ranges: [number, number][] = [];
  let from = 0;
  for (const part of quoteParts(quote)) {
    const at = hay.text.indexOf(part, from);
    if (at < 0) return [];
    ranges.push([hay.map[at]!, hay.map[at + part.length - 1]! + 1]);
    from = at + part.length;
  }
  return ranges;
}

/** Split text into plain and highlighted pieces. */
export function splitByRanges(
  source: string,
  ranges: [number, number][],
): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let pos = 0;
  for (const [start, end] of ranges) {
    if (start > pos) out.push({ text: source.slice(pos, start), hit: false });
    out.push({ text: source.slice(start, end), hit: true });
    pos = end;
  }
  if (pos < source.length) out.push({ text: source.slice(pos), hit: false });
  return out;
}

/**
 * Which of a PDF page's text fragments the quote covers. The fragments are
 * joined, the quote is located in the joined text, and every fragment that
 * overlaps the match is returned.
 */
export function itemsCoveredByQuote(items: string[], quote: string): Set<number> {
  let joined = '';
  const owner: number[] = [];
  items.forEach((str, index) => {
    const s = squash(str).text;
    joined += s;
    for (let i = 0; i < s.length; i++) owner.push(index);
  });
  const covered = new Set<number>();
  let from = 0;
  for (const part of quoteParts(quote)) {
    const at = joined.indexOf(part, from);
    if (at < 0) continue;
    for (let i = at; i < at + part.length; i++) covered.add(owner[i]!);
    from = at + part.length;
  }
  return covered;
}

export function parseMarkdownTable(
  content: string,
): { caption: string; header: string[] | null; rows: string[][] } | null {
  const lines = content.split('\n');
  const first = lines.findIndex((l) => l.trim().startsWith('|'));
  if (first < 0) return null;
  const cells = (l: string) =>
    l
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());
  const tableLines = lines.slice(first).filter((l) => l.trim().startsWith('|'));
  const isRule = (l: string) => /^\|(\s*:?-{3,}:?\s*\|)+$/.test(l.trim());
  const hasHeader = tableLines.length > 1 && isRule(tableLines[1]!);
  return {
    caption: lines.slice(0, first).join(' ').trim(),
    header: hasHeader ? cells(tableLines[0]!) : null,
    rows: tableLines.slice(hasHeader ? 2 : 0).map(cells),
  };
}
