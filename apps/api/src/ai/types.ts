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
