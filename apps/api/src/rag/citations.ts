/**
 * Citations are checked by code, not trusted from the model.
 *
 * The answer model must attach to each claim a passage number and a verbatim
 * quote, written as:  [3: "exact words from passage 3"]
 * This module parses those markers out of the streamed text and checks that
 * each quote really appears in the passage it names. A quote that does not is
 * marked unverified and shown to the user as such.
 */

/** Fold away differences that are not differences of content. */
export function normalizeForMatch(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/­/g, '')
    .replace(/[‘’‚′`]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*$/gm, ' ') // markdown table rule lines
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const squash = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * True when `quote` is text copied from `passage`. Whitespace, typographic
 * quotes/dashes, table pipes and punctuation spacing are ignored; words and
 * numbers must match exactly and in order. An ellipsis in the quote may skip
 * text, but every part on either side must still be found, in order.
 */
export function verifyQuote(quote: string, passage: string): boolean {
  const haystack = squash(normalizeForMatch(passage));
  const parts = normalizeForMatch(quote)
    .split(/\s*(?:\.{3,}|…)\s*/)
    .map(squash)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return false;
  // A couple of characters would match almost any passage; require real content.
  if (parts.reduce((n, p) => n + p.length, 0) < 6) return false;
  let from = 0;
  let found = true;
  for (const part of parts) {
    const at = haystack.indexOf(part, from);
    if (at < 0) {
      found = false;
      break;
    }
    from = at + part.length;
  }
  return found || (quote.includes('|') && verifyRowQuote(quote, passage));
}

const cellsOf = (row: string) =>
  row
    .split('|')
    .map((c) => squash(normalizeForMatch(c)))
    .filter((c) => c.length > 0);

/**
 * Models quoting a table row often skip the cells they do not need:
 * "Region D235 | R-235-3 | 28.6" from "| Region D235 | R-235-3 | 41.0 | 28.6 |".
 * That is still a faithful quote if every cell is a whole cell of ONE row of
 * the passage, in order. Cells from different rows, partial cells or a changed
 * digit do not match.
 */
function verifyRowQuote(quote: string, passage: string): boolean {
  const wanted = cellsOf(quote);
  if (wanted.length < 2 || wanted.join('').length < 6) return false;
  for (const line of passage.split('\n')) {
    if (!line.includes('|')) continue;
    let j = 0;
    for (const cell of cellsOf(line)) if (j < wanted.length && cell === wanted[j]) j += 1;
    if (j === wanted.length) return true;
  }
  return false;
}

export type Piece =
  { type: 'text'; text: string } | { type: 'cite'; passage: number; quote: string };

const OPEN_QUOTED = /^\[\s*(\d{1,2})\s*[:,]\s*["“']/;
const BARE = /^\[\s*([1-9]\d?(?:\s*,\s*[1-9]\d?)*)\s*\]/;
const MAYBE_START = /^\[\s*\d{0,2}\s*[:,]?\s*["“']?$/;
const CLOSE = /["”']\s*\]/;
const MAX_PENDING = 800;

/**
 * Incremental parser for streamed answer text. Feed it deltas; it returns text
 * pieces that are safe to show and citation pieces once a marker is complete.
 * Text that merely looks like the start of a marker is held back until it is
 * clear what it is, so the user never sees half a marker flicker by.
 */
export class CitationStreamParser {
  private buf = '';

  push(delta: string): Piece[] {
    this.buf += delta;
    return this.drain(false);
  }

  end(): Piece[] {
    return this.drain(true);
  }

  private drain(final: boolean): Piece[] {
    const out: Piece[] = [];
    const text = (t: string) => {
      if (!t) return;
      const last = out[out.length - 1];
      if (last?.type === 'text') last.text += t;
      else out.push({ type: 'text', text: t });
    };

    for (;;) {
      const open = this.buf.indexOf('[');
      if (open < 0) {
        text(this.buf);
        this.buf = '';
        break;
      }
      text(this.buf.slice(0, open));
      this.buf = this.buf.slice(open);

      const bare = BARE.exec(this.buf);
      if (bare) {
        for (const n of bare[1]!.split(','))
          out.push({ type: 'cite', passage: Number(n), quote: '' });
        this.buf = this.buf.slice(bare[0].length);
        continue;
      }

      const quoted = OPEN_QUOTED.exec(this.buf);
      if (quoted) {
        const rest = this.buf.slice(quoted[0].length);
        const close = CLOSE.exec(rest);
        if (close) {
          out.push({
            type: 'cite',
            passage: Number(quoted[1]),
            quote: rest.slice(0, close.index).trim(),
          });
          this.buf = rest.slice(close.index + close[0].length);
          continue;
        }
        if (!final && this.buf.length < MAX_PENDING) break; // wait for the rest of the marker
      } else if (!final && MAYBE_START.test(this.buf)) {
        break; // too early to tell
      }

      // Not a citation marker after all: an ordinary bracket.
      text('[');
      this.buf = this.buf.slice(1);
    }
    return out;
  }
}
