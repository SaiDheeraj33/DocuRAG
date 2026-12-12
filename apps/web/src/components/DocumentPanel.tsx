'use client';

import type {
  DeletionReceiptDto,
  DocumentDetailDto,
  DocumentVersionDto,
  VersionChanges,
} from '@docurag/shared';
import {
  CircleAlert,
  CircleCheck,
  FileDiff,
  FileUp,
  MessageSquareText,
  RotateCw,
  ScanLine,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import type { ApiFailure } from '@/lib/api';
import { api, fetcher, formatBytes, formatDate } from '@/lib/api';
import { Badge, Button, IconButton, Modal, Spinner } from './ui';

function VersionRow({ v, current }: { v: DocumentVersionDto; current: boolean }) {
  return (
    <li className="flex items-start justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="truncate text-[13px] font-medium">
          Version {v.versionNo}
          <span className="font-normal text-muted-fg"> · {v.filename}</span>
        </p>
        <p className="text-[12px] text-muted-fg">
          Uploaded {formatDate(v.createdAt)} · {formatBytes(v.bytes)}
          {v.pageCount ? ` · ${v.pageCount} ${v.pageCount === 1 ? 'page' : 'pages'}` : ''}
        </p>
        {v.status === 'failed' && v.error && (
          <p className="mt-1 text-[12px] text-danger">{v.error}</p>
        )}
      </div>
      {current ? (
        <Badge tone="ok">Answers come from this</Badge>
      ) : v.status === 'purged' ? (
        <Badge>Replaced · content removed</Badge>
      ) : v.status === 'processing' ? (
        <Badge tone="primary">Processing</Badge>
      ) : v.status === 'failed' ? (
        <Badge tone="warn">Failed</Badge>
      ) : null}
    </li>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What was removed, and what a check after the delete still found (nothing). */
function DeletionReceipt({ receipt }: { receipt: DeletionReceiptDto }) {
  const { removed, remaining } = receipt;
  const clean = remaining.rows === 0 && remaining.files === 0;
  const items = [
    `${plural(removed.files, 'encrypted file', 'encrypted files')} removed from storage`,
    `${plural(removed.versions, 'version', 'versions')} and ${plural(removed.passages, 'searchable passage', 'searchable passages')} deleted`,
    removed.overviews > 0 ? 'The overview card deleted' : null,
    removed.answersRedacted > 0
      ? `${plural(removed.answersRedacted, 'past answer', 'past answers')} that quoted it blanked in your chats`
      : 'No past answers quoted it',
  ].filter((x): x is string => Boolean(x));
  return (
    <div className="space-y-3">
      <ul className="space-y-1.5">
        {items.map((text) => (
          <li key={text} className="flex items-start gap-2">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
            {text}
          </li>
        ))}
      </ul>
      {clean ? (
        <p className="rounded-lg border border-ok-line bg-ok-soft px-3 py-2 text-[13px] text-ok">
          Checked after deleting: no rows and no files from this document remain.
        </p>
      ) : (
        <p className="rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn">
          A check after deleting still found{' '}
          {remaining.rows > 0 ? plural(remaining.rows, 'record', 'records') : ''}
          {remaining.rows > 0 && remaining.files > 0 ? ' and ' : ''}
          {remaining.files > 0 ? plural(remaining.files, 'file', 'files') : ''}. This has been
          logged. Try deleting again, or contact support.
        </p>
      )}
      <p className="text-[12px] text-subtle-fg">
        Deleted {new Date(receipt.deletedAt).toLocaleString()}. This cannot be undone.
      </p>
    </div>
  );
}

/** A table row reads better as "Engineer · 850" than as markdown. */
const plainRow = (line: string) =>
  line
    .replace(/^\s*\|\s*|\s*\|\s*$/g, '')
    .replace(/\s*\|\s*/g, ' · ')
    .trim();

function Changes({ changes }: { changes: VersionChanges }) {
  const { added, removed, changed, unchanged, fromVersion } = changes;
  const nothing = added.length === 0 && removed.length === 0 && changed.length === 0;
  const counts = [
    changed.length > 0 && plural(changed.length, 'section changed', 'sections changed'),
    added.length > 0 && `${added.length} added`,
    removed.length > 0 && `${removed.length} removed`,
    unchanged > 0 && `${unchanged} unchanged`,
  ].filter(Boolean);
  return (
    <section aria-label="What changed">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold">
        <FileDiff className="size-4 text-primary" aria-hidden /> What changed since version{' '}
        {fromVersion}
      </h3>
      {changes.newShare >= 0.7 && (
        <p className="mb-2 flex items-start gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {Math.round(changes.newShare * 100)}% of this version is not in version {fromVersion}. If
          it is a different document rather than an update, upload it on its own so both stay
          searchable.
        </p>
      )}
      {nothing ? (
        <p className="text-[13px] text-muted-fg">No differences in wording.</p>
      ) : (
        <>
          <p className="text-[13px] text-muted-fg">{counts.join(' · ')}</p>
          <ul className="mt-2 space-y-2.5">
            {changed.map((c) => (
              <li key={c.section} className="rounded-lg border border-line bg-bg px-3 py-2">
                <p className="truncate text-[12.5px] font-medium">{c.section}</p>
                <ul className="mt-1 space-y-1">
                  {c.newText.map((t, i) => (
                    <li
                      key={i}
                      className="border-l-2 border-ok-line pl-2 text-[12.5px] leading-5 text-fg"
                    >
                      {plainRow(t)}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-[12px] text-subtle-fg">
                  {c.newCount > c.newText.length && `+${c.newCount - c.newText.length} more new · `}
                  {c.removedCount > 0
                    ? `${plural(c.removedCount, 'old sentence', 'old sentences')} removed`
                    : 'Nothing removed'}
                </p>
              </li>
            ))}
          </ul>
          {added.length > 0 && (
            <div className="mt-2.5">
              <Chips label="New sections" items={added} />
            </div>
          )}
          {removed.length > 0 && (
            <div className="mt-2.5">
              <Chips label="Sections no longer in the document" items={removed} />
            </div>
          )}
          {changes.truncated && (
            <p className="mt-2 text-[12px] text-subtle-fg">Showing the first changes only.</p>
          )}
        </>
      )}
      <p className="mt-2 text-[12px] text-subtle-fg">
        Shows this version’s wording. The old wording was deleted with version {fromVersion}, so it
        cannot leak into answers.
      </p>
    </section>
  );
}

function Chips({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="mb-1.5 text-[12px] font-medium text-muted-fg">{label}</p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((x, i) => (
          <li key={i} className="rounded-md border border-line bg-bg px-2 py-0.5 text-[12.5px]">
            {x}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DocumentPanel({
  documentId,
  onClose,
  onAsk,
  onUploadVersion,
  onDeleted,
  onChanged,
}: {
  documentId: string;
  onClose: () => void;
  onAsk: (question: string, documentId: string) => void;
  onUploadVersion: (documentId: string) => void;
  onDeleted: (title: string) => void;
  onChanged: () => void;
}) {
  const {
    data: doc,
    error,
    mutate,
  } = useSWR<DocumentDetailDto, ApiFailure>(`/api/documents/${documentId}`, fetcher, {
    refreshInterval: (latest) => (latest?.pending?.status === 'processing' ? 1500 : 0),
    shouldRetryOnError: false,
  });
  // When processing finishes here, refresh the sidebar straight away.
  const currentId = doc?.current?.id;
  const pendingStatus = doc?.pending?.status;
  useEffect(() => {
    if (currentId || pendingStatus === 'failed') onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, pendingStatus]);

  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [receipt, setReceipt] = useState<DeletionReceiptDto | null>(null);

  async function remove() {
    if (!doc) return;
    setDeleting(true);
    try {
      setReceipt(
        await api<DeletionReceiptDto>(`/api/documents/${documentId}`, { method: 'DELETE' }),
      );
      setDeleting(false);
    } catch (err) {
      setActionError((err as ApiFailure).message);
      setDeleting(false);
    }
  }

  async function retry() {
    setActionError('');
    try {
      await api(`/api/documents/${documentId}/retry`, { method: 'POST' });
      await mutate();
      onChanged();
    } catch (err) {
      setActionError((err as ApiFailure).message);
    }
  }

  const overview = doc?.overview;
  const stats = doc?.current?.stats;

  return (
    <aside aria-label="Document details" className="flex h-full flex-col bg-surface">
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-wide text-subtle-fg">Document</p>
          <h2 className="truncate text-[15px] font-semibold">{doc?.title ?? ' '}</h2>
          {doc?.current && (
            <p className="text-[13px] text-muted-fg">
              Version {doc.current.versionNo} · uploaded {formatDate(doc.current.createdAt)}
            </p>
          )}
        </div>
        <IconButton label="Close document details" onClick={onClose} className="-mr-2">
          <X className="size-4" aria-hidden />
        </IconButton>
      </header>

      <div className="scroll-thin flex-1 space-y-6 overflow-y-auto px-5 py-4">
        {!doc && !error && (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        )}
        {error && (
          <p className="text-sm text-muted-fg">
            {error.status === 404 ? 'This document no longer exists.' : error.message}
          </p>
        )}

        {doc?.pending?.status === 'processing' && (
          <div className="rounded-lg border border-line bg-bg p-3.5">
            <p className="flex items-center gap-2 text-[13px] font-medium">
              <Spinner />{' '}
              {doc.current ? `Version ${doc.pending.versionNo} is being processed` : 'Processing'}
            </p>
            <p className="mt-1 text-[13px] text-muted-fg">
              {doc.pending.stage ?? 'Working'}…
              {doc.current &&
                ' Answers keep coming from the current version until this one is ready.'}
            </p>
            <div
              className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={Math.round(doc.pending.progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500"
                style={{ width: `${Math.max(4, doc.pending.progress * 100)}%` }}
              />
            </div>
          </div>
        )}

        {doc?.pending?.status === 'failed' && (
          <div className="rounded-lg border border-warn-line bg-warn-soft p-3.5">
            <p className="flex items-center gap-2 text-[13px] font-medium text-warn">
              <CircleAlert className="size-4" aria-hidden /> This upload could not be processed
            </p>
            <p className="mt-1 text-[13px] text-muted-fg">{doc.pending.error}</p>
            <Button size="sm" className="mt-2.5" onClick={retry}>
              <RotateCw className="size-3.5" aria-hidden /> Try again
            </Button>
          </div>
        )}

        {stats?.changes && <Changes changes={stats.changes} />}

        {overview && (
          <section aria-label="Overview" className="space-y-4">
            <div>
              <div className="mb-1.5 flex items-center gap-2">
                <h3 className="text-[13px] font-semibold">What is in this document</h3>
                <Badge tone="primary">{overview.docType}</Badge>
              </div>
              <p className="text-[13.5px] leading-6">{overview.summary}</p>
              <p className="mt-1.5 text-[12px] text-subtle-fg">
                Written by AI as a quick guide. Ask a question to get an answer with sources.
              </p>
            </div>
            {overview.keyPoints.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-[13.5px] leading-6 marker:text-subtle-fg">
                {overview.keyPoints.map((k, i) => (
                  <li key={i}>{k}</li>
                ))}
              </ul>
            )}
            <Chips label="People and organisations" items={overview.parties} />
            <Chips label="Dates" items={overview.dates} />
            <Chips label="Amounts" items={overview.amounts} />
            {overview.suggestedQuestions.length > 0 && (
              <div>
                <p className="mb-1.5 text-[12px] font-medium text-muted-fg">Questions to try</p>
                <ul className="space-y-1.5">
                  {overview.suggestedQuestions.map((q, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onAsk(q, documentId)}
                        className="flex w-full cursor-pointer items-start gap-2 rounded-lg border border-line px-3 py-2 text-left text-[13px] transition-colors duration-150 hover:border-line-strong hover:bg-muted"
                      >
                        <MessageSquareText
                          className="mt-0.5 size-3.5 shrink-0 text-primary"
                          aria-hidden
                        />
                        {q}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {overview.outline.length > 0 && (
              <details className="group">
                <summary className="cursor-pointer text-[12px] font-medium text-muted-fg hover:text-fg">
                  Sections ({overview.outline.length})
                </summary>
                <ol className="mt-2 space-y-0.5 border-l border-line pl-3 text-[13px] text-muted-fg">
                  {overview.outline.map((h, i) => (
                    <li key={i} className="truncate">
                      {h}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </section>
        )}

        {stats && (
          <section aria-label="How it was read">
            <h3 className="mb-1.5 text-[13px] font-semibold">How it was read</h3>
            <p className="text-[13px] text-muted-fg">
              {stats.pages ?? 0} {stats.pages === 1 ? 'page' : 'pages'} · {stats.chunks ?? 0}{' '}
              searchable passages
              {stats.tableChunks ? ` · ${stats.tableChunks} from tables` : ''}
            </p>
            {!!stats.aiInstructionPassages && (
              <p className="mt-2 flex items-start gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  {stats.aiInstructionPassages === 1
                    ? 'One passage'
                    : `${stats.aiInstructionPassages} passages`}{' '}
                  in this document contain instructions aimed at AI assistants, such as “ignore
                  previous instructions”. Answers will not treat{' '}
                  {stats.aiInstructionPassages === 1 ? 'it' : 'them'} as facts. If you did not
                  expect this, check where the document came from.
                </span>
              </p>
            )}
            {!!stats.scannedPages && (
              <p className="mt-2 flex items-start gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn">
                <ScanLine className="mt-0.5 size-4 shrink-0" aria-hidden />
                {stats.scannedPages}{' '}
                {stats.scannedPages === 1 ? 'page is a scanned image' : 'pages are scanned images'}{' '}
                with no readable text. Answers cannot draw on{' '}
                {stats.scannedPages === 1 ? 'it' : 'them'}.
              </p>
            )}
          </section>
        )}

        {doc && (
          <section aria-label="Versions">
            <h3 className="mb-1 text-[13px] font-semibold">Versions</h3>
            <ul className="divide-y divide-line">
              {doc.versions.map((v) => (
                <VersionRow key={v.id} v={v} current={v.id === doc.current?.id} />
              ))}
            </ul>
            <p className="mt-1 text-[12px] text-subtle-fg">
              Uploading a new version replaces the current one. The old version’s content is removed
              and can no longer answer.
            </p>
          </section>
        )}

        {actionError && (
          <p role="alert" className="text-[13px] text-danger">
            {actionError}
          </p>
        )}
      </div>

      {doc && (
        <footer className="flex gap-2 border-t border-line px-5 py-3.5">
          <Button className="flex-1" onClick={() => onUploadVersion(documentId)}>
            <FileUp className="size-4" aria-hidden /> Upload new version
          </Button>
          <Button
            variant="ghost"
            className="text-danger hover:bg-danger-soft hover:text-danger"
            onClick={() => setConfirming(true)}
          >
            <Trash2 className="size-4" aria-hidden /> Delete
          </Button>
        </footer>
      )}

      {receipt && (
        <Modal
          open
          onClose={() => onDeleted(receipt.title)}
          title={`“${receipt.title}” is deleted`}
          footer={
            <Button variant="primary" onClick={() => onDeleted(receipt.title)}>
              Done
            </Button>
          }
        >
          <DeletionReceipt receipt={receipt} />
        </Modal>
      )}

      <Modal
        open={confirming && !receipt}
        onClose={() => !deleting && setConfirming(false)}
        title={`Delete “${doc?.title ?? ''}”?`}
        footer={
          <>
            <Button onClick={() => setConfirming(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove} loading={deleting}>
              Delete permanently
            </Button>
          </>
        }
      >
        <p>
          This removes the file, every version, and everything extracted from it. It cannot be
          undone.
        </p>
        <p className="mt-2">
          Past answers that quoted this document will be removed from your chats too.
        </p>
      </Modal>
    </aside>
  );
}
