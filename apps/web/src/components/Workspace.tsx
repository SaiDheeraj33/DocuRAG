'use client';

import type {
  ChatEvent,
  CitationDto,
  ConversationDetailDto,
  ConversationDto,
  DocumentDetailDto,
  DocumentDto,
  MeDto,
  MessageDto,
  PassageDto,
  Segment,
  UploadSuggestionDto,
} from '@docurag/shared';
import { clsx } from 'clsx';
import {
  ArrowUp,
  CircleAlert,
  FileText,
  FileUp,
  Files,
  Menu,
  MessageSquarePlus,
  Square,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, FormEvent } from 'react';
import useSWR from 'swr';
import type { ApiFailure } from '@/lib/api';
import { api, fetcher, forgetDirectAccess, streamAnswer, uploadDocument } from '@/lib/api';
import { AccountModal } from './AccountModal';
import { AnswerBody, AssistantMessage } from './Answer';
import { DocumentPanel } from './DocumentPanel';
import { SourcePanel } from './SourcePanel';
import type { SourceTarget } from './SourcePanel';
import { Badge, Button, IconButton, Logo, Modal, Spinner } from './ui';

const ACCEPT = '.pdf,.docx,.txt,.md';
const ACCEPT_RE = /\.(pdf|docx|txt|md)$/i;

type Panel = { kind: 'source'; target: SourceTarget } | { kind: 'document'; id: string } | null;

interface Draft {
  question: string;
  stage: 'searching' | 'reading' | 'writing' | null;
  segments: Segment[];
  citations: CitationDto[];
}

interface Toast {
  id: number;
  tone: 'info' | 'error';
  text: string;
}

interface UploadItem {
  id: number;
  name: string;
  progress: number;
}

const STAGE_TEXT = {
  searching: 'Searching your documents',
  reading: 'Reading the closest passages',
  writing: 'Writing the answer',
} as const;

function DocumentRow({
  doc,
  active,
  onOpen,
}: {
  doc: DocumentDto;
  active: boolean;
  onOpen: () => void;
}) {
  const processing = doc.pending?.status === 'processing';
  const failed = doc.pending?.status === 'failed';
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className={clsx(
          'flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150',
          active ? 'bg-surface shadow-[inset_0_0_0_1px_var(--line)]' : 'hover:bg-surface/70',
        )}
      >
        <FileText className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium">{doc.title}</span>
          {processing ? (
            <span className="mt-1 block">
              <span className="block truncate text-[12px] text-muted-fg">
                {doc.current ? `v${doc.pending!.versionNo}: ` : ''}
                {doc.pending!.stage ?? 'Processing'}…
              </span>
              <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line">
                <span
                  className="block h-full rounded-full bg-primary transition-[width] duration-500"
                  style={{ width: `${Math.max(6, doc.pending!.progress * 100)}%` }}
                />
              </span>
            </span>
          ) : failed ? (
            <span className="flex items-center gap-1 text-[12px] text-danger">
              <CircleAlert className="size-3" aria-hidden />{' '}
              {doc.current ? 'New version failed' : 'Could not be read'}
            </span>
          ) : doc.current ? (
            <span className="block text-[12px] text-muted-fg">
              {doc.current.pageCount ?? 1} {doc.current.pageCount === 1 ? 'page' : 'pages'}
              {doc.current.versionNo > 1 ? ` · v${doc.current.versionNo}` : ''}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

export function Workspace() {
  const router = useRouter();
  const params = useSearchParams();
  const conversationId = params.get('c');

  // ── Data ────────────────────────────────────────────────────────────────
  const {
    data: me,
    error: meError,
    mutate: mutateMe,
  } = useSWR<MeDto, ApiFailure>('/api/me', fetcher, {
    shouldRetryOnError: (err) => err.status === 503, // the API host may be waking up
    errorRetryInterval: 4000,
  });
  useEffect(() => {
    if (meError?.status === 401) router.replace('/sign-in');
  }, [meError, router]);

  const { data: docs, mutate: mutateDocs } = useSWR<DocumentDto[], ApiFailure>(
    me ? '/api/documents' : null,
    fetcher,
    {
      refreshInterval: (latest) =>
        latest?.some((d) => d.pending?.status === 'processing') ? 1500 : 0,
    },
  );
  const { data: conversations, mutate: mutateConversations } = useSWR<
    ConversationDto[],
    ApiFailure
  >(me ? '/api/conversations' : null, fetcher);

  const readyDocs = useMemo(() => (docs ?? []).filter((d) => d.current), [docs]);
  const pdfIds = useMemo(
    () => new Set(readyDocs.filter((d) => d.current!.mime === 'application/pdf').map((d) => d.id)),
    [readyDocs],
  );

  // ── UI state ────────────────────────────────────────────────────────────
  const [panel, setPanel] = useState<Panel>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const notify = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, tone, text }]);
    setTimeout(
      () => setToasts((t) => t.filter((x) => x.id !== id)),
      tone === 'error' ? 9000 : 5000,
    );
  }, []);

  // ── Conversation ────────────────────────────────────────────────────────
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [scope, setScope] = useState<string[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [input, setInput] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const streamingFor = useRef<string | null>(null);
  // The chat the user is in right now. The URL is the lasting record, but it
  // updates a moment after a click; this ref changes at once, so a question
  // typed straight after "New chat" can never land in the previous chat.
  const activeId = useRef<string | null>(conversationId);
  useEffect(() => {
    activeId.current = conversationId;
  }, [conversationId]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // While an answer streams into this conversation, local state is the source of truth.
    if (conversationId && streamingFor.current === conversationId) return;
    if (!conversationId) {
      setMessages([]);
      setScope(null);
      return;
    }
    let cancelled = false;
    setLoadingThread(true);
    api<ConversationDetailDto>(`/api/conversations/${conversationId}`)
      .then((c) => {
        if (cancelled) return;
        setMessages(c.messages);
        setScope(c.scopeDocumentIds);
      })
      .catch((err: ApiFailure) => {
        if (cancelled) return;
        if (err.status === 404) router.replace('/app');
        else notify(err.message, 'error');
      })
      .finally(() => !cancelled && setLoadingThread(false));
    return () => {
      cancelled = true;
    };
  }, [conversationId, router, notify]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, draft]);

  const ask = useCallback(
    async (question: string, scopeOverride?: string[] | null) => {
      const content = question.trim();
      if (!content || draft) return;
      const useScope = scopeOverride === undefined ? scope : scopeOverride;
      if (scopeOverride !== undefined) setScope(scopeOverride);
      setInput('');
      setDraft({ question: content, stage: 'searching', segments: [], citations: [] });

      const abort = new AbortController();
      abortRef.current = abort;
      let id = activeId.current;
      try {
        if (!id) {
          const created = await api<ConversationDto>('/api/conversations', {
            method: 'POST',
            body: { scopeDocumentIds: useScope },
          });
          id = created.id;
          streamingFor.current = id;
          activeId.current = id;
          setMessages([]);
          router.replace(`/app?c=${id}`);
        }
        streamingFor.current = id;

        const onEvent = (event: ChatEvent) => {
          if (event.type === 'user') {
            setMessages((m) => [...m, event.message]);
          } else if (event.type === 'status') {
            setDraft((d) => d && { ...d, stage: event.stage });
          } else if (event.type === 'text') {
            setDraft((d) => {
              if (!d) return d;
              const segments = [...d.segments];
              const last = segments[segments.length - 1];
              if (last?.type === 'text')
                segments[segments.length - 1] = { type: 'text', text: last.text + event.text };
              else segments.push({ type: 'text', text: event.text });
              return { ...d, stage: null, segments };
            });
          } else if (event.type === 'citation') {
            setDraft(
              (d) =>
                d && {
                  ...d,
                  citations: [...d.citations, event.citation],
                  segments: [...d.segments, { type: 'cite', n: event.citation.n }],
                },
            );
          } else if (event.type === 'done') {
            setMessages((m) => [...m, event.message]);
            setDraft(null);
            void mutateConversations();
            void mutateMe();
          } else if (event.type === 'error') {
            notify(event.message, 'error');
          }
        };
        await streamAnswer(id, { content, scopeDocumentIds: useScope }, onEvent, abort.signal);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const f = err as ApiFailure;
          notify(f.message ?? 'Something went wrong. Please try again.', 'error');
          if (f.status === 401) router.replace('/sign-in');
          // Put the question back so it is not lost.
          setInput((v) => v || content);
        }
      } finally {
        setDraft(null);
        abortRef.current = null;
        streamingFor.current = null;
      }
    },
    [draft, scope, router, notify, mutateConversations, mutateMe],
  );

  const stop = () => abortRef.current?.abort();

  const newChat = () => {
    stop();
    activeId.current = null;
    setMessages([]);
    setScope(null);
    setPanel((p) => (p?.kind === 'source' ? null : p));
    setNavOpen(false);
    router.push('/app');
    inputRef.current?.focus();
  };

  const [chatToDelete, setChatToDelete] = useState<ConversationDto | null>(null);
  async function deleteChat() {
    if (!chatToDelete) return;
    try {
      await api(`/api/conversations/${chatToDelete.id}`, { method: 'DELETE' });
      if (chatToDelete.id === conversationId) router.replace('/app');
      void mutateConversations();
    } catch (err) {
      notify((err as ApiFailure).message, 'error');
    }
    setChatToDelete(null);
  }

  // ── Uploads ─────────────────────────────────────────────────────────────
  const fileInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [versionPrompt, setVersionPrompt] = useState<{
    file: File;
    suggestion: UploadSuggestionDto;
    resolve: (choice: 'replace' | 'separate' | 'cancel') => void;
  } | null>(null);

  const handleFiles = useCallback(
    async (files: File[], replaces?: string) => {
      for (const file of files) {
        if (!ACCEPT_RE.test(file.name)) {
          notify(
            `“${file.name}” is not supported. Upload a PDF, Word (.docx), text or Markdown file.`,
            'error',
          );
          continue;
        }
        if (me && file.size > me.limits.maxUploadMb * 1024 * 1024) {
          notify(`“${file.name}” is larger than the ${me.limits.maxUploadMb} MB limit.`, 'error');
          continue;
        }
        let target = replaces;
        if (!target) {
          // Does this look like a newer version of something already here? Ask; never assume.
          const suggestion = await api<UploadSuggestionDto | null>(
            `/api/documents/suggest?filename=${encodeURIComponent(file.name)}`,
          ).catch(() => null);
          if (suggestion) {
            const choice = await new Promise<'replace' | 'separate' | 'cancel'>((resolve) =>
              setVersionPrompt({ file, suggestion, resolve }),
            );
            setVersionPrompt(null);
            if (choice === 'cancel') continue;
            if (choice === 'replace') target = suggestion.documentId;
          }
        }
        const id = Date.now() + Math.random();
        setUploads((u) => [...u, { id, name: file.name, progress: 0 }]);
        try {
          const doc = await uploadDocument(file, {
            replaces: target,
            onProgress: (p) =>
              setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress: p } : x))),
          });
          await mutateDocs();
          setPanel({ kind: 'document', id: doc.id });
        } catch (err) {
          notify(`${file.name}: ${(err as ApiFailure).message}`, 'error');
        } finally {
          setUploads((u) => u.filter((x) => x.id !== id));
        }
      }
      void mutateMe();
    },
    [me, notify, mutateDocs, mutateMe],
  );

  const pickFiles = (replaces?: string) => {
    replaceTarget.current = replaces ?? null;
    fileInput.current?.click();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void handleFiles([...e.dataTransfer.files]);
  };

  // ── Derived ─────────────────────────────────────────────────────────────
  const activeConversation = conversations?.find((c) => c.id === conversationId);
  const scopeDocs = scope ? readyDocs.filter((d) => scope.includes(d.id)) : null;
  const scopeLabel =
    !scopeDocs || scopeDocs.length === 0
      ? 'All documents'
      : scopeDocs.length === 1
        ? scopeDocs[0]!.title
        : `${scopeDocs.length} documents`;
  const canAsk = readyDocs.length > 0;
  const firstDoc = readyDocs[0];
  const { data: firstDetail } = useSWR<DocumentDetailDto, ApiFailure>(
    firstDoc && messages.length === 0 && !draft ? `/api/documents/${firstDoc.id}` : null,
    fetcher,
    { revalidateOnFocus: false },
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    void ask(input);
  }

  // ── Loading and waking states ───────────────────────────────────────────
  if (!me) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
        <Spinner className="size-5" />
        {meError?.status === 503 && (
          <p className="max-w-sm text-sm text-muted-fg">
            The server is waking up. It sleeps when nobody is using it and takes up to a minute to
            start.
          </p>
        )}
        {meError && meError.status !== 503 && meError.status !== 401 && (
          <p className="max-w-sm text-sm text-muted-fg">{meError.message}</p>
        )}
      </div>
    );
  }

  const sidebar = (
    <div className="flex h-full flex-col bg-sidebar">
      <div className="flex h-14 items-center justify-between px-4">
        <Logo />
        <IconButton label="Close menu" className="md:hidden" onClick={() => setNavOpen(false)}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
      <div className="flex gap-2 px-3 pb-3">
        <Button variant="primary" className="flex-1" onClick={() => pickFiles()}>
          <FileUp className="size-4" aria-hidden /> Upload
        </Button>
        <Button onClick={newChat} aria-label="New chat" title="New chat" className="px-3">
          <MessageSquarePlus className="size-4" aria-hidden />
        </Button>
      </div>

      <nav
        className="scroll-thin flex-1 space-y-5 overflow-y-auto px-2 pb-3"
        aria-label="Documents and chats"
      >
        <section>
          <h2 className="flex items-center justify-between px-2.5 pb-1 text-[12px] font-medium uppercase tracking-wide text-subtle-fg">
            Documents
            <span className="normal-case tracking-normal">
              {docs?.length ?? 0}/{me.limits.maxDocuments}
            </span>
          </h2>
          {uploads.length > 0 && (
            <ul className="mb-1 space-y-1">
              {uploads.map((u) => (
                <li key={u.id} className="rounded-lg px-2.5 py-2">
                  <span className="block truncate text-[13px]">{u.name}</span>
                  <span className="text-[12px] text-muted-fg">
                    Uploading {Math.round(u.progress * 100)}%
                  </span>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line">
                    <span
                      className="block h-full rounded-full bg-primary transition-[width]"
                      style={{ width: `${u.progress * 100}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
          {docs && docs.length === 0 && uploads.length === 0 ? (
            <p className="px-2.5 py-2 text-[13px] text-muted-fg">No documents yet.</p>
          ) : (
            <ul className="space-y-0.5">
              {docs?.map((d) => (
                <DocumentRow
                  key={d.id}
                  doc={d}
                  active={panel?.kind === 'document' && panel.id === d.id}
                  onOpen={() => {
                    setPanel({ kind: 'document', id: d.id });
                    setNavOpen(false);
                  }}
                />
              ))}
            </ul>
          )}
        </section>

        <section>
          <h2 className="px-2.5 pb-1 text-[12px] font-medium uppercase tracking-wide text-subtle-fg">
            Chats
          </h2>
          {conversations && conversations.length === 0 ? (
            <p className="px-2.5 py-2 text-[13px] text-muted-fg">
              Your questions will appear here.
            </p>
          ) : (
            <ul className="space-y-0.5">
              {conversations?.map((c) => (
                <li key={c.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      router.push(`/app?c=${c.id}`);
                      setNavOpen(false);
                    }}
                    aria-current={c.id === conversationId ? 'page' : undefined}
                    className={clsx(
                      'block w-full cursor-pointer truncate rounded-lg py-2 pl-2.5 pr-9 text-left text-[13.5px] transition-colors duration-150',
                      c.id === conversationId
                        ? 'bg-surface font-medium shadow-[inset_0_0_0_1px_var(--line)]'
                        : 'hover:bg-surface/70',
                    )}
                  >
                    {c.title}
                  </button>
                  <IconButton
                    label={`Delete chat “${c.title}”`}
                    onClick={() => setChatToDelete(c)}
                    className="absolute right-1 top-1/2 size-7 -translate-y-1/2 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </section>
      </nav>

      <div className="border-t border-line p-2">
        <button
          type="button"
          onClick={() => setAccountOpen(true)}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 hover:bg-surface/70"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
            <UserRound className="size-4" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">{me.user.name}</span>
            <span className="block truncate text-[12px] text-muted-fg">{me.user.email}</span>
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="flex h-dvh overflow-hidden"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          const replaces = replaceTarget.current ?? undefined;
          replaceTarget.current = null;
          void handleFiles(replaces ? files.slice(0, 1) : files, replaces);
        }}
      />

      {/* Sidebar: fixed column on desktop, drawer on mobile. */}
      <div className="hidden w-72 shrink-0 border-r border-line md:block">{sidebar}</div>
      {navOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/40"
            onClick={() => setNavOpen(false)}
          />
          <div className="relative h-full w-[min(20rem,85vw)] shadow-card">{sidebar}</div>
        </div>
      )}

      {/* Chat */}
      <main className="flex min-w-0 flex-1 flex-col bg-surface">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3 sm:px-5">
          <IconButton label="Open menu" className="md:hidden" onClick={() => setNavOpen(true)}>
            <Menu className="size-5" aria-hidden />
          </IconButton>
          <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold">
            {activeConversation?.title ?? 'New chat'}
          </h1>
          <Button
            size="sm"
            onClick={() => setScopeOpen(true)}
            disabled={readyDocs.length === 0}
            title="Choose which documents to search"
          >
            <Files className="size-3.5" aria-hidden />
            <span className="max-w-40 truncate">{scopeLabel}</span>
          </Button>
        </header>

        <div className="scroll-thin flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
            {loadingThread ? (
              <div className="flex justify-center py-16">
                <Spinner />
              </div>
            ) : messages.length === 0 && !draft ? (
              <EmptyState
                hasDocs={(docs?.length ?? 0) > 0}
                canAsk={canAsk}
                onUpload={() => pickFiles()}
                suggestions={firstDetail?.overview?.suggestedQuestions ?? []}
                suggestionSource={firstDetail?.title}
                onAsk={(q) => void ask(q)}
              />
            ) : (
              <ol className="space-y-7">
                {messages.map((m) => (
                  <li key={m.id} className="animate-rise">
                    {m.role === 'user' ? (
                      <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-muted px-4 py-2.5">
                        {m.content}
                      </div>
                    ) : (
                      <AssistantMessage
                        message={m}
                        onOpenCitation={(citation) =>
                          setPanel({ kind: 'source', target: { kind: 'citation', citation } })
                        }
                        onOpenPassage={(passage: PassageDto) =>
                          setPanel({ kind: 'source', target: { kind: 'passage', passage } })
                        }
                      />
                    )}
                  </li>
                ))}
                {draft && (
                  <>
                    {!messages.some(
                      (m) =>
                        m.role === 'user' &&
                        m.content === draft.question &&
                        m === messages[messages.length - 1],
                    ) && (
                      <li className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-muted px-4 py-2.5 opacity-70">
                        {draft.question}
                      </li>
                    )}
                    <li aria-live="polite" aria-busy="true">
                      {draft.segments.length === 0 ? (
                        <p className="flex items-center gap-2 text-sm text-muted-fg">
                          <Spinner /> {draft.stage ? STAGE_TEXT[draft.stage] : 'Working'}…
                        </p>
                      ) : (
                        <AnswerBody
                          segments={draft.segments}
                          citations={draft.citations}
                          streaming
                          onOpen={(citation) =>
                            setPanel({ kind: 'source', target: { kind: 'citation', citation } })
                          }
                        />
                      )}
                    </li>
                  </>
                )}
              </ol>
            )}
            <div ref={bottomRef} className="h-4" />
          </div>
        </div>

        <div className="shrink-0 border-t border-line bg-surface px-4 pb-4 pt-3 sm:px-6">
          <form onSubmit={submit} className="mx-auto w-full max-w-3xl">
            {!me.capacityAvailable && (
              <p className="mb-2 flex items-center gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[13px] text-warn">
                <CircleAlert className="size-4 shrink-0" aria-hidden />
                Today’s free AI capacity is used up. It resets at{' '}
                {new Date(me.capacityResetsAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
                .
              </p>
            )}
            <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-surface p-2 transition-colors focus-within:border-primary">
              <label htmlFor="question" className="sr-only">
                Ask a question about your documents
              </label>
              <textarea
                id="question"
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void ask(input);
                  }
                }}
                rows={1}
                maxLength={2000}
                disabled={!canAsk}
                placeholder={
                  canAsk
                    ? 'Ask a question about your documents'
                    : (docs?.length ?? 0) > 0
                      ? 'Your document is still being read…'
                      : 'Upload a document to start asking questions'
                }
                className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-subtle-fg focus-visible:outline-none disabled:cursor-not-allowed [field-sizing:content]"
              />
              {draft ? (
                <button
                  type="button"
                  onClick={stop}
                  aria-label="Stop answering"
                  title="Stop"
                  className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-fg text-surface transition-opacity hover:opacity-85"
                >
                  <Square className="size-3.5 fill-current" aria-hidden />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!canAsk || !input.trim()}
                  aria-label="Send question"
                  title="Send"
                  className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-primary text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ArrowUp className="size-5" aria-hidden />
                </button>
              )}
            </div>
            <p className="mt-2 text-center text-[12px] text-subtle-fg">
              Answers come only from your documents. Click a number to check the source.
              {` ${me.usage.questionsToday}/${me.limits.dailyQuestions} questions today.`}
            </p>
          </form>
        </div>
      </main>

      {/* Right panel: column on large screens, full-screen sheet below that. */}
      {panel && (
        <div className="fixed inset-0 z-30 bg-surface lg:static lg:z-auto lg:w-[30rem] lg:shrink-0 lg:border-l lg:border-line">
          {panel.kind === 'source' ? (
            <SourcePanel
              key={
                panel.target.kind === 'citation'
                  ? `c-${panel.target.citation.chunkId}-${panel.target.citation.n}`
                  : `p-${panel.target.passage.chunkId}`
              }
              target={panel.target}
              pdfIds={pdfIds}
              onClose={() => setPanel(null)}
            />
          ) : (
            <DocumentPanel
              key={panel.id}
              documentId={panel.id}
              onClose={() => setPanel(null)}
              onAsk={(q, docId) => {
                setPanel(null);
                // Ask in a fresh chat limited to this document.
                activeId.current = null;
                setMessages([]);
                if (conversationId) router.push('/app');
                void ask(q, [docId]);
              }}
              onUploadVersion={(id) => pickFiles(id)}
              onChanged={() => void mutateDocs()}
              onDeleted={(title) => {
                setPanel(null);
                notify(`“${title}” and everything taken from it has been deleted.`);
                void mutateDocs();
                void mutateMe();
                // Answers that quoted it were redacted: reload the open chat.
                const open = activeId.current;
                if (open) {
                  api<ConversationDetailDto>(`/api/conversations/${open}`)
                    .then((c) => {
                      setMessages(c.messages);
                      setScope(c.scopeDocumentIds);
                    })
                    .catch(() => undefined);
                }
              }}
            />
          )}
        </div>
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-primary/10 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-primary bg-surface px-8 py-6 text-center shadow-card">
            <FileUp className="mx-auto size-6 text-primary" aria-hidden />
            <p className="mt-2 font-medium">Drop to upload</p>
            <p className="text-[13px] text-muted-fg">PDF, Word, text or Markdown</p>
          </div>
        </div>
      )}

      {/* Which documents to search */}
      <Modal
        open={scopeOpen}
        onClose={() => setScopeOpen(false)}
        title="Search in"
        footer={
          <Button variant="primary" onClick={() => setScopeOpen(false)}>
            Done
          </Button>
        }
      >
        <fieldset className="space-y-1">
          <legend className="sr-only">Documents to search</legend>
          <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-fg hover:bg-muted">
            <input
              type="radio"
              name="scope"
              className="size-4 accent-[var(--primary)]"
              checked={!scope || scope.length === 0}
              onChange={() => setScope(null)}
            />
            <span className="font-medium">All documents</span>
          </label>
          <div className="my-1 border-t border-line" />
          {readyDocs.map((d) => (
            <label
              key={d.id}
              className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-fg hover:bg-muted"
            >
              <input
                type="checkbox"
                className="size-4 accent-[var(--primary)]"
                checked={scope?.includes(d.id) ?? false}
                onChange={(e) => {
                  const next = new Set(scope ?? []);
                  if (e.target.checked) next.add(d.id);
                  else next.delete(d.id);
                  setScope(next.size ? [...next] : null);
                }}
              />
              <span className="min-w-0 truncate">{d.title}</span>
              {d.current!.versionNo > 1 && <Badge>v{d.current!.versionNo}</Badge>}
            </label>
          ))}
        </fieldset>
      </Modal>

      {/* New version, or a separate document? */}
      <Modal
        open={!!versionPrompt}
        onClose={() => versionPrompt?.resolve('cancel')}
        title="Is this a new version?"
        footer={
          <>
            <Button onClick={() => versionPrompt?.resolve('separate')}>Keep both</Button>
            <Button variant="primary" onClick={() => versionPrompt?.resolve('replace')}>
              Replace the old version
            </Button>
          </>
        }
      >
        <p>
          <span className="font-medium text-fg">{versionPrompt?.file.name}</span> looks like a newer
          version of{' '}
          <span className="font-medium text-fg">“{versionPrompt?.suggestion.title}”</span>.
        </p>
        <p className="mt-2">
          If you replace it, answers will come only from the new file and the old version’s content
          is removed. If you keep both, answers may draw on either, and conflicts will be pointed
          out.
        </p>
      </Modal>

      <Modal
        open={!!chatToDelete}
        onClose={() => setChatToDelete(null)}
        title="Delete this chat?"
        footer={
          <>
            <Button onClick={() => setChatToDelete(null)}>Cancel</Button>
            <Button variant="danger" onClick={deleteChat}>
              Delete chat
            </Button>
          </>
        }
      >
        <p>
          “{chatToDelete?.title}” and its answers will be removed. Your documents are not affected.
        </p>
      </Modal>

      <AccountModal
        open={accountOpen}
        me={me}
        onClose={() => setAccountOpen(false)}
        onSignedOut={() => {
          forgetDirectAccess();
          router.replace('/');
        }}
      />

      {/* Toasts */}
      <div
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
        aria-live="polite"
        role="status"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={clsx(
              'pointer-events-auto animate-rise rounded-xl border px-4 py-3 text-sm shadow-card',
              t.tone === 'error'
                ? 'border-danger/30 bg-danger-soft text-danger'
                : 'border-line bg-surface',
            )}
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function EmptyState({
  hasDocs,
  canAsk,
  onUpload,
  suggestions,
  suggestionSource,
  onAsk,
}: {
  hasDocs: boolean;
  canAsk: boolean;
  onUpload: () => void;
  suggestions: string[];
  suggestionSource?: string;
  onAsk: (q: string) => void;
}) {
  if (!hasDocs) {
    return (
      <div className="mx-auto max-w-md py-12 text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-primary-soft text-primary">
          <FileUp className="size-6" aria-hidden />
        </span>
        <h2 className="mt-4 text-xl font-semibold tracking-tight">Upload your first document</h2>
        <p className="mt-2 text-muted-fg">
          Add a contract, policy, manual or report. You will get a short overview of what is in it,
          and you can start asking questions.
        </p>
        <Button variant="primary" className="mt-6 h-11 px-5" onClick={onUpload}>
          <FileUp className="size-4" aria-hidden /> Choose files
        </Button>
        <p className="mt-3 text-[13px] text-subtle-fg">
          or drop them anywhere on this page · PDF, Word, text, Markdown
        </p>
      </div>
    );
  }
  if (!canAsk) {
    return (
      <div className="mx-auto max-w-md py-12 text-center">
        <Spinner className="mx-auto size-5" />
        <h2 className="mt-4 text-lg font-semibold">Reading your document</h2>
        <p className="mt-2 text-muted-fg">
          You can ask questions as soon as it is ready. This usually takes under a minute.
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-xl py-10">
      <h2 className="text-xl font-semibold tracking-tight">What would you like to know?</h2>
      <p className="mt-2 text-muted-fg">
        Ask in plain language. You will get an answer with the exact passages it came from, or a
        clear “not found” if your documents do not say.
      </p>
      {suggestions.length > 0 && (
        <div className="mt-6">
          <p className="mb-2 text-[12px] font-medium text-muted-fg">
            Suggested from {suggestionSource ? `“${suggestionSource}”` : 'your documents'}
          </p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {suggestions.map((q) => (
              <li key={q}>
                <button
                  type="button"
                  onClick={() => onAsk(q)}
                  className="h-full w-full cursor-pointer rounded-xl border border-line px-3.5 py-3 text-left text-[13.5px] transition-colors duration-150 hover:border-line-strong hover:bg-muted"
                >
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
