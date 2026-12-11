/**
 * Turns the positioned text fragments of one PDF page into reading-order
 * blocks: headings, paragraphs and tables.
 *
 * Everything here works from the PDF's own text layer. A table cell's value is
 * the text the PDF contains, never a model's reading of a picture, so a number
 * cannot be "misread". What can go wrong is structure: a value landing in the
 * wrong column of a complicated table.
 */

export interface TextItem {
  str: string;
  /** Left edge, baseline y (PDF units, origin bottom-left), width and font height. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Cell {
  x0: number;
  x1: number;
  text: string;
}

export interface Line {
  y: number;
  h: number;
  cells: Cell[];
}

export type Block =
  | { type: 'heading'; text: string; level: number; page: number }
  | { type: 'para'; text: string; page: number }
  | { type: 'table'; rows: string[][]; page: number };

const NUMERIC = /^[\s$€£₹¥(+-]*\d[\d,.\s]*%?\)?[*†]?$/;
// Column headings that are numbers: years and fiscal periods ("2024", "FY2023").
const PERIOD_LABEL = /^(fy\s?)?(19|20)\d{2}$/i;
const BULLET = /^([•◦▪■●○‣–—-]|\(?[a-zA-Z0-9]{1,3}[.)])\s+\S/;

const text = (line: Line) => line.cells.map((c) => c.text).join(' ');

/** Group fragments into lines, and split each line into cells at wide gaps. */
export function buildLines(items: TextItem[]): Line[] {
  const usable = items.filter((i) => i.str.trim().length > 0 && i.h > 0);
  usable.sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: TextItem[][] = [];
  for (const item of usable) {
    const row = rows[rows.length - 1];
    const ref = row?.[0];
    if (row && ref && Math.abs(ref.y - item.y) <= Math.max(2, Math.min(ref.h, item.h) * 0.45))
      row.push(item);
    else rows.push([item]);
  }

  return rows
    .map((row) => {
      row.sort((a, b) => a.x - b.x);
      const h = Math.max(...row.map((i) => i.h));
      const cells: Cell[] = [];
      for (const item of row) {
        const prev = cells[cells.length - 1];
        const gap = prev ? item.x - prev.x1 : 0;
        if (!prev || gap > Math.max(h * 1.15, 7)) {
          cells.push({ x0: item.x, x1: item.x + item.w, text: item.str.trim() });
        } else {
          const needsSpace =
            gap > h * 0.15 && !prev.text.endsWith(' ') && !item.str.startsWith(' ');
          prev.text = (prev.text + (needsSpace ? ' ' : '') + item.str).replace(/\s+/g, ' ');
          prev.x1 = Math.max(prev.x1, item.x + item.w);
        }
      }
      // Collapse dot leaders ("Total . . . . . . 12") that forms and contents pages use.
      for (const c of cells)
        c.text = c.text
          .replace(/(?:\s*\.){4,}/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      return { y: row[0]!.y, h, cells: cells.filter((c) => c.text.length > 0) };
    })
    .filter((l) => l.cells.length > 0);
}

/**
 * Two-column pages: without this, a line would read "left column text | right
 * column text" and sentences from the two columns would be interleaved.
 * Finds a consistent gutter and re-orders runs of lines so the left column is
 * read before the right one.
 */
export function unweaveColumns(lines: Line[], pageWidth: number): Line[] {
  const centers: number[] = [];
  for (const l of lines) {
    if (l.cells.length !== 2) continue;
    const [a, b] = l.cells as [Cell, Cell];
    if (a.text.length < 25 || b.text.length < 25) continue;
    const c = (a.x1 + b.x0) / 2;
    if (c > pageWidth * 0.3 && c < pageWidth * 0.7) centers.push(c);
  }
  if (centers.length < Math.max(6, lines.length * 0.2)) return lines;

  const buckets = new Map<number, number>();
  for (const c of centers)
    buckets.set(Math.round(c / 10), (buckets.get(Math.round(c / 10)) ?? 0) + 1);
  const [bucket, count] = [...buckets.entries()].sort((a, b) => b[1] - a[1])[0]!;
  if (count < centers.length * 0.6) return lines;
  const gutter = bucket * 10;

  const out: Line[] = [];
  let left: Line[] = [];
  let right: Line[] = [];
  const flush = () => {
    out.push(...left, ...right);
    left = [];
    right = [];
  };
  for (const l of lines) {
    const crosses = l.cells.some((c) => c.x0 < gutter - 4 && c.x1 > gutter + 4);
    const tableLike = l.cells.length > 2;
    if (crosses || tableLike) {
      flush();
      out.push(l);
      continue;
    }
    const lc = l.cells.filter((c) => c.x1 <= gutter + 4);
    const rc = l.cells.filter((c) => c.x0 >= gutter - 4);
    if (lc.length) left.push({ ...l, cells: lc });
    if (rc.length) right.push({ ...l, cells: rc });
  }
  flush();
  return out;
}

function isTableRow(line: Line): boolean {
  if (line.cells.length < 2) return false;
  // Two long cells side by side is prose in columns, not a table row.
  if (line.cells.length === 2 && line.cells.every((c) => c.text.length > 60)) return false;
  return true;
}

/** Assign cells to columns by horizontal overlap, so empty cells stay empty. */
export function alignRows(rows: Line[]): string[][] {
  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.cells.length, (counts.get(r.cells.length) ?? 0) + 1);
  const modal = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]![0];

  // Column bands = merged x-ranges of the cells in rows with the usual cell count.
  const spans = rows
    .filter((r) => r.cells.length === modal)
    .flatMap((r) => r.cells.map((c) => [c.x0, c.x1] as [number, number]))
    .sort((a, b) => a[0] - b[0]);
  const bands: [number, number][] = [];
  for (const [x0, x1] of spans) {
    const last = bands[bands.length - 1];
    if (last && x0 <= last[1] - 1) last[1] = Math.max(last[1], x1);
    else bands.push([x0, x1]);
  }
  if (bands.length < 2) return rows.map((r) => r.cells.map((c) => c.text));

  return rows.map((r) => {
    const out = new Array<string>(bands.length).fill('');
    for (const c of r.cells) {
      let best = 0;
      let bestScore = -Infinity;
      bands.forEach(([b0, b1], i) => {
        const overlapWidth = Math.min(c.x1, b1) - Math.max(c.x0, b0);
        const score =
          overlapWidth > 0 ? overlapWidth : -Math.abs((c.x0 + c.x1) / 2 - (b0 + b1) / 2) - 1000;
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      });
      out[best] = out[best] ? `${out[best]} ${c.text}` : c.text;
    }
    return out;
  });
}

function looksLikeTable(run: Line[]): boolean {
  const rows = run.filter((r) => r.cells.length >= 2);
  if (rows.length < 2) return false;
  const cells = run.flatMap((r) => r.cells);
  // Long cells mean prose (often a sentence broken up by inline maths), not a table.
  if (cells.some((c) => c.text.length > 70)) return false;
  const numericShare = cells.filter((c) => NUMERIC.test(c.text)).length / cells.length;
  const wide = run.filter((r) => r.cells.length >= 3).length / run.length;
  const avgLen = cells.reduce((s, c) => s + c.text.length, 0) / cells.length;
  if (wide >= 0.5) return true;
  if (numericShare >= 0.25) return true;
  // Key/value tables ("Notice period    30 days") need a few rows of short cells.
  return run.length >= 3 && avgLen < 40;
}

export interface HeadingContext {
  /** Most common font height in the document: the body text size. */
  bodyHeight: number;
}

const NUMBERED_HEADING = /^((?:\d{1,2}\.)*\d{1,2})[.)]?\s+\p{Lu}/u;
const NAMED_HEADING =
  /^(?:section|article|chapter|part|appendix|annex|schedule|exhibit|clause)\s+[\dIVXLA-Z]+\b/i;

/** Numbered ("3.2 Notice") or named ("Article IV") headings, recognisable from the text alone. */
export function isExplicitHeading(line: Line): boolean {
  const t = line.cells[0]?.text ?? '';
  return line.cells.length === 1 && (NUMBERED_HEADING.test(t) || NAMED_HEADING.test(t));
}

export function headingLevel(line: Line, ctx: HeadingContext): number | null {
  if (line.cells.length !== 1) return null;
  const t = line.cells[0]!.text;
  const wordCount = t.split(/\s+/).length;
  if (t.length < 3 || t.length > 120 || wordCount > 16) return null;
  if (/[.;,:]$/.test(t) && !NAMED_HEADING.test(t)) return null;
  if (BULLET.test(t) && !NUMBERED_HEADING.test(t)) return null;

  const ratio = line.h / ctx.bodyHeight;
  const numbered = NUMBERED_HEADING.exec(t);
  if (numbered && wordCount <= 12) return Math.min(4, numbered[1]!.split('.').length);
  if (NAMED_HEADING.test(t) && wordCount <= 12) return 1;
  if (ratio >= 1.6) return 1;
  if (ratio >= 1.3) return 2;
  if (ratio >= 1.15) return 3;
  const letters = t.replace(/[^\p{L}]/gu, '');
  if (
    letters.length >= 4 &&
    letters === letters.toUpperCase() &&
    wordCount <= 10 &&
    !/\d{3,}/.test(t)
  )
    return 3;
  return null;
}

/** Convert the lines of one page into blocks. */
export function buildBlocks(lines: Line[], page: number, ctx: HeadingContext): Block[] {
  const blocks: Block[] = [];
  let para: Line[] = [];

  const flushPara = () => {
    if (para.length === 0) return;
    let out = '';
    for (const l of para) {
      const t = text(l);
      if (!out) out = t;
      else if (/[\p{L}][-\u00AD\u2010\u2011]$/u.test(out) && /^\p{Ll}/u.test(t))
        out = out.slice(0, -1) + t; // de-hyphenate
      else out += ` ${t}`;
    }
    blocks.push({
      type: 'para',
      text: out
        .replace(/\u00AD/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
      page,
    });
    para = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    // Table: a run of consecutive multi-cell lines.
    if (isTableRow(line)) {
      let j = i;
      while (j < lines.length) {
        if (isTableRow(lines[j]!)) j++;
        // A short single-cell line between two rows is a wrapped cell or a group label.
        else if (
          j + 1 < lines.length &&
          lines[j]!.cells.length === 1 &&
          lines[j]!.cells[0]!.text.length <= 40 &&
          isTableRow(lines[j + 1]!)
        )
          j++;
        else break;
      }
      const run = lines.slice(i, j);
      if (looksLikeTable(run)) {
        flushPara();
        blocks.push({ type: 'table', rows: alignRows(run), page });
        i = j;
        continue;
      }
    }

    let level = headingLevel(line, ctx);
    // A heading stands alone. Three or more consecutive lines in the same font
    // are a paragraph set in a larger size, not three headings.
    if (level !== null && !isExplicitHeading(line)) {
      const same = (l: Line | undefined) =>
        !!l && l.cells.length === 1 && Math.abs(l.h - line.h) < 0.3;
      let run = 1;
      for (let k = i - 1; same(lines[k]); k--) run++;
      for (let k = i + 1; same(lines[k]); k++) run++;
      if (run >= 3) level = null;
    }
    if (level !== null) {
      flushPara();
      blocks.push({ type: 'heading', text: text(line), level, page });
      i++;
      continue;
    }

    const prev = para[para.length - 1];
    if (prev) {
      const gap = prev.y - line.y;
      const newParagraph = gap > Math.max(prev.h, line.h) * 1.75 || BULLET.test(text(line));
      if (newParagraph) flushPara();
    }
    para.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

/** Most common font height, weighted by how much text uses it. */
export function bodyHeight(pages: Line[][]): number {
  // Count prose lines only. In a table-heavy document the most common size is
  // the small table font, which would make ordinary sentences look like headings.
  const tally = (proseOnly: boolean) => {
    const weight = new Map<number, number>();
    for (const lines of pages) {
      for (const l of lines) {
        if (proseOnly && (l.cells.length !== 1 || text(l).length < 40)) continue;
        const key = Math.round(l.h * 2) / 2;
        weight.set(key, (weight.get(key) ?? 0) + text(l).length);
      }
    }
    return weight;
  };
  let weight = tally(true);
  if (weight.size === 0) weight = tally(false);
  const top = [...weight.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : 10;
}

/**
 * Drop running headers, footers and page numbers: lines in the top or bottom
 * margin whose text (digits ignored) repeats on many pages.
 */
export function stripRepeatedMargins(pages: { lines: Line[]; height: number }[]): Line[][] {
  const norm = (l: Line) => text(l).replace(/\d+/g, '#').toLowerCase().trim();
  const inMargin = (l: Line, height: number) => l.y > height * 0.92 || l.y < height * 0.08;
  const seen = new Map<string, number>();
  for (const p of pages) {
    const keys = new Set(p.lines.filter((l) => inMargin(l, p.height)).map(norm));
    for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.4));
  const pageNumber = /^(page\s*)?#(\s*(of|\/)\s*#)?$/;
  return pages.map((p) =>
    p.lines.filter((l) => {
      if (!inMargin(l, p.height)) return true;
      const k = norm(l);
      if (pageNumber.test(k)) return false;
      return (seen.get(k) ?? 0) < threshold;
    }),
  );
}

export function tableToMarkdown(rows: string[][], headerRow?: string[]): string {
  const esc = (s: string) => s.replace(/\|/g, '/').trim();
  const line = (r: string[]) => `| ${r.map(esc).join(' | ')} |`;
  const body = rows.map(line);
  if (!headerRow) return body.join('\n');
  return [line(headerRow), `| ${headerRow.map(() => '---').join(' | ')} |`, ...body].join('\n');
}

/** A first row with no numeric cells is treated as the column headings. */
export function splitHeader(rows: string[][]): { header?: string[]; body: string[][] } {
  if (rows.length < 2) return { body: rows };
  const labelOnly = (r: string[]) =>
    r.every((c) => c.length === 0 || !NUMERIC.test(c) || PERIOD_LABEL.test(c));
  if (!labelOnly(rows[0]!)) return { body: rows };
  // The first row is the header. Further rows belong to it only when they are
  // partial lines of a wrapped, multi-row header: text-only with gaps. A full
  // row of text ("Hotel | EUR 160 | Line manager") is data, not header.
  const width0 = Math.max(...rows.map((r) => r.length));
  const filled = Array.from({ length: width0 }, (_, col) => (rows[0]![col] ?? '').length > 0);
  let n = 1;
  while (
    n < rows.length - 1 &&
    n < 8 &&
    labelOnly(rows[n]!) &&
    (rows[n]!.some((c) => c.length === 0) || filled.some((f) => !f))
  ) {
    rows[n]!.forEach((c, col) => {
      if (c.length > 0) filled[col] = true;
    });
    n++;
  }
  const width = Math.max(...rows.map((r) => r.length));
  const header = Array.from({ length: width }, (_, col) =>
    rows
      .slice(0, n)
      .map((r) => r[col] ?? '')
      .filter((c) => c.length > 0)
      .join(' '),
  );
  if (header.filter((c) => c.length > 0).length < 2) return { body: rows };
  return { header, body: rows.slice(n) };
}
