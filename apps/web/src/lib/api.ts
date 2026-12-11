import type { ApiError, ChatEvent, DocumentDto } from '@docurag/shared';

/** An error whose message is written for the user and safe to show as-is. */
export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

async function failure(res: Response): Promise<ApiFailure> {
  let body: ApiError | { message?: string } | undefined;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (body && 'error' in body && body.error)
    return new ApiFailure(body.error.message, res.status, body.error.code);
  // Better Auth errors use { message, code }.
  if (body && 'message' in body && body.message)
    return new ApiFailure(body.message, res.status, 'auth');
  return new ApiFailure('Something went wrong. Please try again.', res.status, 'unknown');
}

/** JSON request through the same-origin gateway (session cookie attached by the browser). */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET',
      headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiFailure(
      'You appear to be offline. Check your connection and try again.',
      0,
      'network',
    );
  }
  if (!res.ok) throw await failure(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const fetcher = <T>(path: string) => api<T>(path);

// ── Direct-to-API access ───────────────────────────────────────────────────
// Uploads, chat streams and PDF downloads go straight to the API host with a
// short-lived token, so they are not limited by the web host's proxy.

interface Token {
  token: string;
  apiOrigin: string;
  expiresAt: number;
}

let cached: Token | undefined;
let pending: Promise<Token> | undefined;

export async function directAccess(): Promise<Token> {
  if (cached && cached.expiresAt - Date.now() > 60_000) return cached;
  pending ??= api<{ token: string; apiOrigin: string; expiresIn: number }>('/api/token')
    .then(
      (t) =>
        (cached = {
          token: t.token,
          apiOrigin: t.apiOrigin,
          expiresAt: Date.now() + t.expiresIn * 1000,
        }),
    )
    .finally(() => (pending = undefined));
  return pending;
}

export function forgetDirectAccess(): void {
  cached = undefined;
}

export function uploadDocument(
  file: File,
  opts: { replaces?: string; onProgress?: (fraction: number) => void },
): Promise<DocumentDto> {
  return directAccess().then(
    ({ token, apiOrigin }) =>
      new Promise<DocumentDto>((resolve, reject) => {
        const form = new FormData();
        // Fields before the file, so the server has them when the file arrives.
        if (opts.replaces) form.append('replaces', opts.replaces);
        form.append('file', file);
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${apiOrigin}/api/documents`);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
        };
        xhr.onerror = () =>
          reject(
            new ApiFailure(
              'The upload was interrupted. Check your connection and try again.',
              0,
              'network',
            ),
          );
        xhr.onload = () => {
          let body: unknown;
          try {
            body = JSON.parse(xhr.responseText);
          } catch {
            body = undefined;
          }
          if (xhr.status >= 200 && xhr.status < 300) return resolve(body as DocumentDto);
          const err = (body as ApiError | undefined)?.error;
          reject(
            new ApiFailure(
              err?.message ?? 'The upload failed. Please try again.',
              xhr.status,
              err?.code ?? 'unknown',
            ),
          );
        };
        xhr.send(form);
      }),
  );
}

/** Ask a question and receive the reply as a stream of events. */
export async function streamAnswer(
  conversationId: string,
  body: { content: string; scopeDocumentIds?: string[] | null },
  onEvent: (event: ChatEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const { token, apiOrigin } = await directAccess();
  let res: Response;
  try {
    res = await fetch(`${apiOrigin}/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiFailure(
      'Could not reach the server. Check your connection and try again.',
      0,
      'network',
    );
  }
  if (!res.ok || !res.body) throw await failure(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (block.startsWith('data: ')) onEvent(JSON.parse(block.slice(6)) as ChatEvent);
    }
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
