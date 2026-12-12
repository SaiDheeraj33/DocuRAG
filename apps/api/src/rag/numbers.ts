import type { CitationDto, Segment } from '@docurag/shared';
import { normalizeForMatch } from './citations';

/**
 * Numbers are checked by code, like quotes.
 *
 * A verified quote proves the cited words exist. It does not prove the
 * sentence around it is right: the model can quote "Q1 revenue 4.2" and
 * "Q2 revenue 3.9" and then write "revenue was 8.3 for the half year". That
 * sum appears in no source. This check takes every number in the statement a
 * citation supports and looks for it in the passages that statement cites.
 * Numbers not found there are reported, so the reader knows which figure was
 * calculated or invented rather than read.
 */

const NUMBER = /(?<![\p{L}\p{N}])\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/gu;

// prettier-ignore
const WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, half: 50, quarter: 25,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12,
};
const WORD = new RegExp(`\\b(${Object.keys(WORDS).join('|')})\\b`, 'g');
// "twenty five", "twenty-five" → 25
// prettier-ignore
const COMPOUND = /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-](one|two|three|four|five|six|seven|eight|nine)\b/g;

/** "1,200.50" → "1200.5"; "007" → "7". Same spelling for the same value. */
function canonical(raw: string): string {
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) ? String(n) : raw;
}

/** Every number written with digits, in canonical form. */
export function digitsIn(text: string): string[] {
  return [...normalizeForMatch(text).matchAll(NUMBER)].map((m) => canonical(m[0]));
}

/** Numbers a source supports: its digits, plus numbers written as words ("sixty days"). */
function numbersIn(text: string): Set<string> {
  const norm = normalizeForMatch(text);
  const out = new Set(digitsIn(norm));
  for (const m of norm.matchAll(COMPOUND)) out.add(String(WORDS[m[1]!]! + WORDS[m[2]!]!));
  for (const m of norm.matchAll(WORD)) out.add(String(WORDS[m[1]!]));
  // "15%" may be written "0.15", and "EUR 2.5m" as "2,500,000": too clever to
  // chase. Those cases show as a flag the reader can check in one click.
  return out;
}

const LIST_MARKER = /^\s*(?:[*\-•]|\d{1,2}[.)])\s+/;

/**
 * The statement a citation group supports: the text between the previous
 * citation (or the start of the line) and this one, from its last sentence.
 */
function statementBefore(segments: Segment[], index: number): string {
  let text = '';
  for (let i = index - 1; i >= 0; i--) {
    const s = segments[i]!;
    if (s.type === 'cite') break;
    text = s.text + text;
  }
  const line = text.split('\n').pop() ?? '';
  // Last sentence: split after . ! ? followed by a space and a capital or digit.
  const sentence = line.split(/(?<=[.!?])\s+(?=[\p{Lu}\d"“(])/u).pop() ?? '';
  return sentence.replace(LIST_MARKER, '');
}

/**
 * Mark each citation with the numbers in its statement that none of the
 * passages cited for that statement contain. Only statements with at least one
 * verified quote are checked: unverified citations are already flagged.
 *
 * `passageText` maps a chunk id to the passage the model was given, with its
 * section path and document title (a heading such as "Annual report 2024"
 * legitimately supplies a year).
 */
export function checkNumbers(
  segments: Segment[],
  citations: CitationDto[],
  passageText: Map<string, string>,
): void {
  const byN = new Map(citations.map((c) => [c.n, c]));
  for (let i = 0; i < segments.length; i++) {
    if (segments[i]!.type !== 'cite') continue;
    // A run of adjacent citations supports one statement together.
    const group: CitationDto[] = [];
    const start = i;
    while (i < segments.length && segments[i]!.type === 'cite') {
      const c = byN.get((segments[i] as { n: number }).n);
      if (c) group.push(c);
      i++;
    }
    i--;
    if (!group.some((c) => c.verified)) continue;

    const claimed = new Set(digitsIn(statementBefore(segments, start)));
    if (claimed.size === 0) continue;
    const supported = new Set<string>();
    for (const c of group) {
      for (const n of numbersIn(c.quote)) supported.add(n);
      for (const n of numbersIn(passageText.get(c.chunkId) ?? '')) supported.add(n);
    }
    const missing = [...claimed].filter((n) => !supported.has(n));
    if (missing.length > 0) for (const c of group) c.unsupportedNumbers = missing;
  }
}
