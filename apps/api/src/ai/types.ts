/** What one provider call cost. Neurons are Cloudflare's unit for the free daily allowance. */
export interface Usage {
  model: string;
  tokensIn: number;
  tokensOut: number;
  neurons: number;
}

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<{ vectors: number[][]; usage: Usage }>;
}

export interface Reranker {
  readonly model: string;
  /** Returns one relevance score (0..1) per input text, in input order. */
  rerank(query: string, texts: string[]): Promise<{ scores: number[]; usage: Usage }>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  usage: Usage;
}

export interface ChatModel {
  readonly id: string;
  complete(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult>;
  /** Calls `onText` with each piece of the reply as it arrives. */
  stream(
    messages: ChatMessage[],
    onText: (delta: string) => void,
    options?: ChatOptions,
  ): Promise<ChatResult>;
}

/** The provider's quota or rate limit is used up. The caller may try another model. */
export class CapacityError extends Error {
  constructor(message = 'AI capacity is used up for now.') {
    super(message);
    this.name = 'CapacityError';
  }
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface AiStack {
  embedder: Embedder;
  reranker: Reranker;
  /** Answer models in order of preference. Later ones are fallbacks. */
  chat: ChatModel[];
}

/**
 * Retry a provider call after a network failure or a server-side error (5xx),
 * with a short backoff. Quota and rate-limit errors are not retried here: the
 * caller moves to another model instead.
 */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      // 5xx and 429 (a short rate limit, not the daily allowance, which is a
      // CapacityError) usually clear within seconds.
      const transient = err instanceof ProviderError && (err.status >= 500 || err.status === 429);
      if (!transient || i >= attempts) throw err;
      const base = err.status === 429 ? 1500 : 400;
      await new Promise((r) => setTimeout(r, base * 2 ** (i - 1)));
    }
  }
}
