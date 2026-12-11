'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import { directAccess } from '@/lib/api';
import { itemsCoveredByQuote } from '@/lib/highlight';
import { IconButton, Spinner } from './ui';

// Served from our own origin (copied into public/ at build time).
pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/**
 * One page of the original PDF, with the quoted words highlighted on it.
 * This is the check that matters most: the user sees the source itself, not
 * our extraction of it.
 */
export default function PdfPage({
  documentId,
  page,
  quote,
}: {
  documentId: string;
  page: number;
  quote?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [file, setFile] = useState<{ url: string; httpHeaders: Record<string, string> } | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [pages, setPages] = useState(0);
  const [current, setCurrent] = useState(page);
  const [items, setItems] = useState<string[]>([]);

  useEffect(() => setCurrent(page), [page, documentId]);

  useEffect(() => {
    let cancelled = false;
    setFile(null);
    setFailed(false);
    directAccess()
      .then(({ token, apiOrigin }) => {
        if (!cancelled) {
          setFile({
            url: `${apiOrigin}/api/documents/${documentId}/file`,
            httpHeaders: { Authorization: `Bearer ${token}` },
          });
        }
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [documentId]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry!.contentRect.width)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Only highlight on the page the citation points to.
  const covered = useMemo(
    () => (quote && current === page ? itemsCoveredByQuote(items, quote) : new Set<number>()),
    [items, quote, current, page],
  );
  const renderText = useCallback(
    ({ str, itemIndex }: { str: string; itemIndex: number }) =>
      covered.has(itemIndex) ? `<mark>${escapeHtml(str)}</mark>` : escapeHtml(str),
    [covered],
  );

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-[12px] font-medium text-muted-fg">Original page</p>
        {pages > 0 && (
          <div className="flex items-center gap-1 text-[12px] text-muted-fg">
            <IconButton
              label="Previous page"
              className="size-7"
              disabled={current <= 1}
              onClick={() => setCurrent((p) => p - 1)}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </IconButton>
            <span aria-live="polite">
              Page {current} of {pages}
            </span>
            <IconButton
              label="Next page"
              className="size-7"
              disabled={current >= pages}
              onClick={() => setCurrent((p) => p + 1)}
            >
              <ChevronRight className="size-4" aria-hidden />
            </IconButton>
          </div>
        )}
      </div>
      <div ref={wrap} className="min-h-40 overflow-hidden rounded-lg border border-line bg-white">
        {failed ? (
          <p className="p-4 text-sm text-muted-fg">The original page could not be loaded.</p>
        ) : !file || width === 0 ? (
          <div className="flex h-40 items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <Document
            file={file}
            onLoadSuccess={(doc) => setPages(doc.numPages)}
            onLoadError={() => setFailed(true)}
            loading={
              <div className="flex h-40 items-center justify-center">
                <Spinner />
              </div>
            }
            error={
              <p className="p-4 text-sm text-muted-fg">The original page could not be loaded.</p>
            }
          >
            <Page
              pageNumber={Math.min(Math.max(current, 1), pages || current)}
              width={width}
              renderAnnotationLayer={false}
              renderTextLayer
              customTextRenderer={renderText}
              onGetTextSuccess={(content) =>
                setItems(content.items.map((i) => ('str' in i ? i.str : '')))
              }
              loading={<div style={{ height: Math.round(width * 1.3) }} />}
            />
          </Document>
        )}
      </div>
    </div>
  );
}
