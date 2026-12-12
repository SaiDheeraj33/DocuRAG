'use client';

import type { CitationDto, MessageDto, PassageDto, Segment } from '@docurag/shared';
import { clsx } from 'clsx';
import {
  BadgeCheck,
  Calculator,
  CircleAlert,
  FileSearch,
  Hourglass,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Fragment } from 'react';
import type { ReactNode } from 'react';

type Inline = { type: 'text'; text: string } | { type: 'cite'; n: number };
interface Block {
  list: boolean;
  inline: Inline[];
}

const LIST_MARKER = /^\s*(?:[*\-•]|\d{1,2}[.)])\s+/;

/**
 * Turn answer segments into paragraphs and list items. Model output is treated
 * as plain text: only line breaks, list markers and **bold** are interpreted.
 * Nothing is rendered as HTML, a link or an image, so text planted in a
 * document cannot make the page load or leak anything.
 */
function toBlocks(segments: Segment[]): Block[] {
  const blocks: Block[] = [];
  let line: Inline[] = [];
  const end = () => {
    const first = line[0];
    let list = false;
    if (first?.type === 'text') {
      const stripped = first.text.replace(LIST_MARKER, '');
      list = stripped !== first.text;
      first.text = list ? stripped : first.text.trimStart();
    }
    const hasContent = line.some((t) => t.type === 'cite' || t.text.trim().length > 0);
    if (hasContent) blocks.push({ list, inline: line });
    line = [];
  };
  for (const seg of segments) {
    if (seg.type === 'cite') {
      line.push(seg);
      continue;
    }
    const parts = seg.text.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) end();
      if (part) line.push({ type: 'text', text: part });
    });
  }
  end();
  return blocks;
}

/** One-line preview of a passage; table markup is flattened to plain text. */
function snippet(content: string): string {
  return content
    .replace(/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*$/gm, ' ')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/(?:\s*·\s*){2,}/g, ' · ')
    .replace(/^\s*·\s*|\s*·\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function bold(text: string): ReactNode[] {
  return text
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part));
}

export function CitationChip({
  citation,
  onOpen,
}: {
  citation: CitationDto;
  onOpen: (c: CitationDto) => void;
}) {
  const label = citation.verified
    ? `Source ${citation.n}: ${citation.documentTitle}, page ${citation.pageStart}. Quote verified.`
    : `Source ${citation.n}: ${citation.documentTitle}, page ${citation.pageStart}. Quote could not be verified.`;
  return (
    <button
      type="button"
      onClick={() => onOpen(citation)}
      aria-label={label}
      title={citation.quote ? `“${citation.quote}”` : label}
      className={clsx(
        'mx-0.5 inline-flex h-5 min-w-5 cursor-pointer items-center justify-center rounded-md border px-1 align-[1px] text-[11px] font-semibold transition-colors duration-150',
        citation.verified
          ? 'border-ok-line bg-ok-soft text-ok hover:border-ok'
          : 'border-warn-line bg-warn-soft text-warn hover:border-warn',
      )}
    >
      {citation.n}
      {!citation.verified && <span aria-hidden>?</span>}
    </button>
  );
}

export function AnswerBody({
  segments,
  citations,
  onOpen,
  streaming,
}: {
  segments: Segment[];
  citations: CitationDto[];
  onOpen: (c: CitationDto) => void;
  streaming?: boolean;
}) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  const blocks = toBlocks(segments);

  const renderInline = (block: Block, isLast: boolean) => {
    const cited = block.inline.some((t) => t.type === 'cite');
    const unsupported = [
      ...new Set(
        block.inline.flatMap((t) =>
          t.type === 'cite' ? (byN.get(t.n)?.unsupportedNumbers ?? []) : [],
        ),
      ),
    ];
    const length = block.inline.reduce((n, t) => n + (t.type === 'text' ? t.text.length : 0), 0);
    return (
      <>
        {block.inline.map((t, i) => {
          if (t.type === 'text') return <Fragment key={i}>{bold(t.text)}</Fragment>;
          const c = byN.get(t.n);
          return c ? <CitationChip key={i} citation={c} onOpen={onOpen} /> : null;
        })}
        {/* A statement with no source is flagged, never passed off as grounded. */}
        {!streaming && !cited && length > 90 && (
          <span
            className="ml-1.5 inline-flex items-center gap-1 rounded-md bg-warn-soft px-1.5 py-0.5 align-[1px] text-[11px] font-medium text-warn"
            title="The model gave no source for this sentence. Treat it as unverified."
          >
            <CircleAlert className="size-3" aria-hidden /> no source
          </span>
        )}
        {/* A number the cited passages do not contain was calculated or invented. */}
        {!streaming && unsupported.length > 0 && (
          <span
            className="ml-1.5 inline-flex items-center gap-1 rounded-md bg-warn-soft px-1.5 py-0.5 align-[1px] text-[11px] font-medium text-warn"
            title={`${unsupported.join(', ')} does not appear in the cited source. It may have been calculated or misread: check it against the source.`}
          >
            <Calculator className="size-3" aria-hidden /> {unsupported.join(', ')} not in source
          </span>
        )}
        {streaming && isLast && (
          <span
            className="ml-0.5 inline-block h-4 w-[2px] translate-y-[3px] bg-fg animate-blink"
            aria-hidden
          />
        )}
      </>
    );
  };

  // Group consecutive list items into one list.
  const groups: { list: boolean; items: Block[] }[] = [];
  for (const b of blocks) {
    const last = groups[groups.length - 1];
    if (last && last.list === b.list && b.list) last.items.push(b);
    else groups.push({ list: b.list, items: [b] });
  }
  const lastBlock = blocks[blocks.length - 1];

  return (
    <div className="space-y-3 text-[15px] leading-7">
      {groups.map((g, gi) =>
        g.list ? (
          <ul key={gi} className="list-disc space-y-1.5 pl-5 marker:text-subtle-fg">
            {g.items.map((b, i) => (
              <li key={i}>{renderInline(b, b === lastBlock)}</li>
            ))}
          </ul>
        ) : (
          <p key={gi}>{renderInline(g.items[0]!, g.items[0] === lastBlock)}</p>
        ),
      )}
    </div>
  );
}

function SourceList({
  citations,
  onOpen,
}: {
  citations: CitationDto[];
  onOpen: (c: CitationDto) => void;
}) {
  if (citations.length === 0) return null;
  const verified = citations.filter((c) => c.verified).length;
  const unsupported = [...new Set(citations.flatMap((c) => c.unsupportedNumbers ?? []))];
  return (
    <div className="mt-4 border-t border-line pt-3">
      <p className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-muted-fg">
        <BadgeCheck className="size-3.5 text-ok" aria-hidden />
        {verified === citations.length
          ? `${verified} ${verified === 1 ? 'quote' : 'quotes'} checked against your documents`
          : `${verified} of ${citations.length} quotes could be checked against your documents`}
      </p>
      {unsupported.length > 0 && (
        <p className="mb-2 flex items-start gap-1.5 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[12.5px] text-warn">
          <Calculator className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            {unsupported.length === 1 ? 'The number' : 'The numbers'} {unsupported.join(', ')}{' '}
            {unsupported.length === 1 ? 'does' : 'do'} not appear in the cited sources, so the AI
            calculated or inferred {unsupported.length === 1 ? 'it' : 'them'}. The quoted figures
            are real: check {unsupported.length === 1 ? 'it' : 'them'} against them before relying
            on {unsupported.length === 1 ? 'it' : 'them'}.
          </span>
        </p>
      )}
      <ul className="space-y-1.5">
        {citations.map((c) => (
          <li key={c.n}>
            <button
              type="button"
              onClick={() => onOpen(c)}
              className="group flex w-full cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-left transition-colors duration-150 hover:border-line-strong hover:bg-muted"
            >
              <span
                className={clsx(
                  'mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border px-1 text-[11px] font-semibold',
                  c.verified
                    ? 'border-ok-line bg-ok-soft text-ok'
                    : 'border-warn-line bg-warn-soft text-warn',
                )}
              >
                {c.n}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">
                  {c.documentTitle}
                  <span className="font-normal text-muted-fg">
                    {' '}
                    · page {c.pageStart}
                    {c.pageEnd > c.pageStart ? `–${c.pageEnd}` : ''} · v{c.versionNo}
                  </span>
                </span>
                {c.quote && (
                  <span className="line-clamp-2 text-[13px] text-muted-fg">“{c.quote}”</span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Notice({
  tone,
  icon,
  title,
  children,
}: {
  tone: 'info' | 'warn';
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={clsx(
        'rounded-xl border px-4 py-3',
        tone === 'warn' ? 'border-warn-line bg-warn-soft' : 'border-line bg-surface',
      )}
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        {icon}
        {title}
      </p>
      {children && <div className="mt-1.5 text-sm text-muted-fg">{children}</div>}
    </div>
  );
}

export function AssistantMessage({
  message,
  onOpenCitation,
  onOpenPassage,
}: {
  message: MessageDto;
  onOpenCitation: (c: CitationDto) => void;
  onOpenPassage: (p: PassageDto) => void;
}) {
  if (message.status === 'redacted') {
    return (
      <p className="flex items-center gap-2 text-sm italic text-muted-fg">
        <Trash2 className="size-4 shrink-0" aria-hidden />
        {message.content}
      </p>
    );
  }
  if (message.status === 'capacity') {
    return (
      <Notice
        tone="warn"
        icon={<Hourglass className="size-4 text-warn" aria-hidden />}
        title="Free capacity used up for today"
      >
        {message.content}
      </Notice>
    );
  }
  if (message.status === 'error') {
    return (
      <Notice
        tone="warn"
        icon={<ShieldAlert className="size-4 text-warn" aria-hidden />}
        title="Something went wrong"
      >
        {message.content}
      </Notice>
    );
  }
  if (message.status === 'not_found') {
    return (
      <div className="space-y-3">
        <Notice
          tone="info"
          icon={<FileSearch className="size-4 text-muted-fg" aria-hidden />}
          title="Not found in your documents"
        >
          I only answer from what your documents say, so I won’t guess. Try rephrasing, or check
          that the right document is uploaded and selected.
        </Notice>
        {message.nearest.length > 0 && (
          <div>
            <p className="mb-2 text-[12px] font-medium text-muted-fg">Closest passages I found</p>
            <ul className="space-y-1.5">
              {message.nearest.map((p) => (
                <li key={p.chunkId}>
                  <button
                    type="button"
                    onClick={() => onOpenPassage(p)}
                    className="w-full cursor-pointer rounded-lg border border-line bg-surface px-3 py-2 text-left transition-colors duration-150 hover:border-line-strong hover:bg-muted"
                  >
                    <span className="block truncate text-[13px] font-medium">
                      {p.documentTitle}
                      <span className="font-normal text-muted-fg"> · page {p.pageStart}</span>
                    </span>
                    <span className="line-clamp-2 text-[13px] text-muted-fg">
                      {snippet(p.content)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }
  return (
    <div>
      <AnswerBody
        segments={message.segments}
        citations={message.citations}
        onOpen={onOpenCitation}
      />
      <SourceList citations={message.citations} onOpen={onOpenCitation} />
    </div>
  );
}
