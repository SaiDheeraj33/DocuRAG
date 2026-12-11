'use client';

import type { CitationDto, PassageDto } from '@docurag/shared';
import { BadgeCheck, CircleAlert, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import useSWR from 'swr';
import type { ApiFailure } from '@/lib/api';
import { fetcher, formatDate } from '@/lib/api';
import { findQuote, parseMarkdownTable, splitByRanges } from '@/lib/highlight';
import { IconButton, Spinner } from './ui';

// pdf.js is large and browser-only: load it when a source is first opened.
const PdfPage = dynamic(() => import('./PdfPage'), { ssr: false });

export type SourceTarget =
  { kind: 'citation'; citation: CitationDto } | { kind: 'passage'; passage: PassageDto };

function PassageText({ passage, quote }: { passage: PassageDto; quote?: string }) {
  const table = passage.kind === 'table' ? parseMarkdownTable(passage.content) : null;
  if (table) {
    return (
      <div>
        {table.caption && <p className="mb-2 text-[13px] font-medium">{table.caption}</p>}
        <div className="scroll-thin overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-[12.5px]">
            {table.header && (
              <thead className="bg-muted text-left">
                <tr>
                  {table.header.map((h, i) => (
                    <th
                      key={i}
                      scope="col"
                      className="border-b border-line px-2.5 py-1.5 font-medium"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {table.rows.map((row, r) => {
                // Highlight the row the quote comes from.
                const hit = quote
                  ? findQuote(row.join(' '), quote).length > 0 ||
                    findQuote(quote, row.join(' ')).length > 0
                  : false;
                return (
                  <tr key={r} className={hit ? 'bg-mark/60' : undefined}>
                    {row.map((cell, c) => (
                      <td
                        key={c}
                        className="border-b border-line px-2.5 py-1.5 align-top tabular-nums last:border-r-0"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  const pieces = splitByRanges(passage.content, quote ? findQuote(passage.content, quote) : []);
  return (
    <p className="whitespace-pre-wrap text-[13.5px] leading-6">
      {pieces.map((p, i) =>
        p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
      )}
    </p>
  );
}

export function SourcePanel({
  target,
  pdfIds,
  onClose,
}: {
  target: SourceTarget;
  /** Documents whose original file is a PDF and can be shown page by page. */
  pdfIds: Set<string>;
  onClose: () => void;
}) {
  const citation = target.kind === 'citation' ? target.citation : undefined;
  const chunkId = citation?.chunkId ?? (target.kind === 'passage' ? target.passage.chunkId : '');
  // Always re-read the passage: it may have been deleted or replaced since the answer was written.
  const {
    data: passage,
    error,
    isLoading,
  } = useSWR<PassageDto, ApiFailure>(`/api/chunks/${chunkId}`, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const quote = citation?.quote || undefined;
  const title =
    passage?.documentTitle ??
    citation?.documentTitle ??
    (target.kind === 'passage' ? target.passage.documentTitle : '');
  const page = passage?.pageStart ?? citation?.pageStart ?? 1;

  return (
    <aside aria-label="Source" className="flex h-full flex-col bg-surface">
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-wide text-subtle-fg">Source</p>
          <h2 className="truncate text-[15px] font-semibold">{title}</h2>
          <p className="text-[13px] text-muted-fg">
            Page {page}
            {citation &&
              ` · version ${citation.versionNo}, uploaded ${formatDate(citation.uploadedAt)}`}
          </p>
        </div>
        <IconButton label="Close source" onClick={onClose} className="-mr-2">
          <X className="size-4" aria-hidden />
        </IconButton>
      </header>

      <div className="scroll-thin flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {citation &&
          (citation.verified ? (
            <p className="flex items-start gap-2 rounded-lg border border-ok-line bg-ok-soft px-3 py-2 text-[13px] text-ok">
              <BadgeCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              This quote was found word for word in the passage below.
            </p>
          ) : (
            <p className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              This quote could not be found in the passage. Treat the sentence it supports as
              unverified.
            </p>
          ))}

        {citation?.quote && (
          <figure>
            <figcaption className="mb-1 text-[12px] font-medium text-muted-fg">Quoted</figcaption>
            <blockquote className="border-l-2 border-primary pl-3 text-[13.5px] leading-6">
              “{citation.quote}”
            </blockquote>
          </figure>
        )}

        {isLoading && (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        )}
        {error && (
          <p className="rounded-lg border border-line bg-muted px-3 py-2.5 text-[13px] text-muted-fg">
            {error.status === 404
              ? 'This passage is no longer available. Its document was deleted or replaced by a newer version, so the text has been removed.'
              : error.message}
          </p>
        )}
        {passage && (
          <>
            <section aria-label="Passage">
              <p className="mb-2 text-[12px] font-medium text-muted-fg">
                Passage{passage.sectionPath ? ` · ${passage.sectionPath}` : ''}
              </p>
              <div className="rounded-lg border border-line bg-bg p-3.5">
                <PassageText passage={passage} quote={quote} />
              </div>
            </section>
            {pdfIds.has(passage.documentId) && (
              <PdfPage documentId={passage.documentId} page={passage.pageStart} quote={quote} />
            )}
          </>
        )}
      </div>
    </aside>
  );
}
