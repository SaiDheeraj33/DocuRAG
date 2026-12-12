import mammoth from 'mammoth';
import { parse as parseHtml } from 'node-html-parser';
import type { HTMLElement } from 'node-html-parser';
import { getDocumentProxy } from 'unpdf';
import {
  bodyHeight,
  buildBlocks,
  buildLines,
  stripRepeatedMargins,
  unweaveColumns,
} from './layout';
import type { Block, Line, TextItem } from './layout';

export interface ParsedDocument {
  pageCount: number;
  blocks: Block[];
  /** Pages with almost no text layer: scanned images we cannot read. */
  scannedPages: number[];
}

export class ParseError extends Error {
  constructor(
    message: string,
    /** Safe to show to the user. */
    readonly userMessage: string,
  ) {
    super(message);
    this.name = 'ParseError';
  }
}

const SCANNED_PAGE_MAX_CHARS = 25;

/** Called as pages are read, so a long PDF shows progress instead of a frozen bar. */
export type OnPages = (done: number, total: number) => Promise<unknown> | void;

export async function parsePdf(
  data: Buffer,
  maxPages: number,
  onPages?: OnPages,
): Promise<ParsedDocument> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(data));
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'PasswordException') {
      throw new ParseError(
        'password protected',
        'This PDF is password-protected. Remove the password and upload it again.',
      );
    }
    throw new ParseError(
      `pdf open failed: ${name}`,
      'This file could not be opened as a PDF. It may be damaged.',
    );
  }

  try {
    if (pdf.numPages > maxPages) {
      throw new ParseError(
        'too many pages',
        `This PDF has ${pdf.numPages} pages. The limit is ${maxPages}. Split it into parts and upload them separately.`,
      );
    }

    const pages: { lines: Line[]; height: number; width: number; chars: number }[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      if (onPages && n > 1 && n % 25 === 1) await onPages(n - 1, pdf.numPages);
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const [a, b, c, d, e, f] = raw.transform as number[];
        // Skip rotated text (watermarks, vertical labels in margins).
        if (Math.abs(b ?? 0) > 0.01 || Math.abs(c ?? 0) > 0.01) continue;
        const h = Math.abs(d ?? 0) || raw.height || Math.abs(a ?? 0);
        items.push({ str: raw.str, x: e ?? 0, y: f ?? 0, w: raw.width, h });
      }
      const lines = unweaveColumns(buildLines(items), viewport.width);
      const chars = items.reduce((s, i) => s + i.str.trim().length, 0);
      pages.push({ lines, height: viewport.height, width: viewport.width, chars });
      page.cleanup();
    }

    const cleaned = stripRepeatedMargins(pages);
    const ctx = { bodyHeight: bodyHeight(cleaned) };
    const blocks: Block[] = [];
    const scannedPages: number[] = [];
    cleaned.forEach((lines, i) => {
      if (pages[i]!.chars <= SCANNED_PAGE_MAX_CHARS) scannedPages.push(i + 1);
      blocks.push(...buildBlocks(lines, i + 1, ctx));
    });
    return { pageCount: pdf.numPages, blocks, scannedPages };
  } finally {
    // Free the parsed document; a failure here must not mask the real error.
    await Promise.resolve(pdf.loadingTask?.destroy?.()).catch(() => undefined);
  }
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export async function parseDocx(data: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: data })).value;
  } catch {
    throw new ParseError(
      'docx open failed',
      'This file could not be opened as a Word document. It may be damaged.',
    );
  }
  const root = parseHtml(html);
  const blocks: Block[] = [];
  const visit = (el: HTMLElement) => {
    const tag = el.tagName?.toLowerCase();
    if (!tag) return;
    if (/^h[1-6]$/.test(tag)) {
      const t = clean(el.text);
      if (t) blocks.push({ type: 'heading', text: t, level: Math.min(4, Number(tag[1])), page: 1 });
    } else if (tag === 'p') {
      const t = clean(el.text);
      if (t) blocks.push({ type: 'para', text: t, page: 1 });
    } else if (tag === 'ul' || tag === 'ol') {
      el.querySelectorAll('li').forEach((li) => {
        const t = clean(li.text);
        if (t) blocks.push({ type: 'para', text: `• ${t}`, page: 1 });
      });
    } else if (tag === 'table') {
      const rows = el
        .querySelectorAll('tr')
        .map((tr) => tr.querySelectorAll('td,th').map((td) => clean(td.text)))
        .filter((r) => r.some((c) => c.length > 0));
      if (rows.length) blocks.push({ type: 'table', rows, page: 1 });
    } else {
      el.childNodes.forEach((c) => visit(c as HTMLElement));
    }
  };
  root.childNodes.forEach((c) => visit(c as HTMLElement));
  return { pageCount: 1, blocks, scannedPages: [] };
}

export function parsePlainText(data: Buffer): ParsedDocument {
  const text = data.toString('utf8').replace(/\r\n/g, '\n');
  const blocks: Block[] = [];
  for (const part of text.split(/\n\s*\n/)) {
    const t = part.trim();
    if (!t) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(t);
    if (heading && !t.includes('\n')) {
      blocks.push({
        type: 'heading',
        text: heading[2]!.trim(),
        level: Math.min(4, heading[1]!.length),
        page: 1,
      });
    } else {
      blocks.push({ type: 'para', text: clean(t), page: 1 });
    }
  }
  return { pageCount: 1, blocks, scannedPages: [] };
}

export const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
} as const;

/**
 * Decide the file type from its first bytes, not from the name or the
 * browser-supplied content type, which an attacker controls.
 */
export function sniffMime(data: Buffer, filename: string): string | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return MIME.pdf;
  const isZip = data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
  if (isZip) {
    // A .docx is a zip that contains word/document.xml.
    return data.includes(Buffer.from('word/document.xml')) ? MIME.docx : null;
  }
  const ext = filename.toLowerCase().split('.').pop();
  if (ext === 'txt' || ext === 'md') {
    // Plain text must not contain NUL bytes.
    if (data.subarray(0, 8192).includes(0)) return null;
    return ext === 'md' ? MIME.md : MIME.txt;
  }
  return null;
}

export async function parseDocument(
  data: Buffer,
  mime: string,
  maxPages: number,
  onPages?: OnPages,
): Promise<ParsedDocument> {
  if (mime === MIME.pdf) return parsePdf(data, maxPages, onPages);
  if (mime === MIME.docx) return parseDocx(data);
  return parsePlainText(data);
}
