import { OpenAiCompatChat } from './openaiCompat';
import { CapacityError, ProviderError, withRetry } from './types';
import type { ChatModel, Embedder, Reranker, Usage } from './types';

interface Credentials {
  accountId: string;
  apiToken: string;
}

interface Meta {
  cost_metric_value_1?: number;
  neurons?: number;
}

/** Name the network failure (fetch hides it in `cause`), for logs. */
export function describe(err: unknown): string {
  const e = err as Error & { cause?: { code?: string; message?: string } };
  return [e.name, e.cause?.code ?? e.cause?.message].filter(Boolean).join(': ');
}

const baseUrl = (c: Credentials) =>
  `https://api.cloudflare.com/client/v4/accounts/${c.accountId}/ai`;

function run<T>(c: Credentials, model: string, body: unknown): Promise<T> {
  return withRetry(() => runOnce<T>(c, model, body));
}

async function runOnce<T>(c: Credentials, model: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl(c)}/run/${model}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw new ProviderError(`${model}: request failed (${describe(err)})`, 503);
  }
  const text = await res.text();
  if (res.status < 500 && /\b4006\b|daily free allocation/i.test(text)) {
    throw new CapacityError(`${model}: daily allowance reached`);
  }
  // Any other 429 is a short rate limit: retried, and never reported to the
  // user as the day's allowance being gone.
  if (res.status === 429) throw new ProviderError(`${model}: rate limited`, 429);
  if (!res.ok)
    throw new ProviderError(`${model}: HTTP ${res.status} ${text.slice(0, 200)}`, res.status);
  const json = JSON.parse(text) as { success?: boolean; result: T; errors?: unknown };
  if (json.success === false)
    throw new ProviderError(`${model}: ${JSON.stringify(json.errors).slice(0, 200)}`, 502);
  return json.result;
}

function usageOf(model: string, meta: Meta | undefined): Usage {
  return {
    model,
    tokensIn: meta?.cost_metric_value_1 ?? 0,
    tokensOut: 0,
    neurons: meta?.neurons ?? 0,
  };
}

const EMBED_MODEL = '@cf/baai/bge-m3';
const EMBED_BATCH = 24;

/** bge-m3: 1024-dimension multilingual embeddings, 8k-token input. */
export class CloudflareEmbedder implements Embedder {
  readonly model = EMBED_MODEL;
  readonly dimensions = 1024;

  constructor(private readonly creds: Credentials) {}

  async embed(texts: string[]): Promise<{ vectors: number[][]; usage: Usage }> {
    const vectors: number[][] = [];
    const total: Usage = { model: this.model, tokensIn: 0, tokensOut: 0, neurons: 0 };
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const result = await run<{ data: number[][]; meta?: Meta }>(this.creds, EMBED_MODEL, {
        text: batch,
      });
      if (result.data.length !== batch.length) {
        throw new ProviderError(
          `${EMBED_MODEL}: expected ${batch.length} vectors, got ${result.data.length}`,
          502,
        );
      }
      vectors.push(...result.data);
      const u = usageOf(this.model, result.meta);
      total.tokensIn += u.tokensIn;
      total.neurons += u.neurons;
    }
    return { vectors, usage: total };
  }
}

const RERANK_MODEL = '@cf/baai/bge-reranker-base';

/** Cross-encoder that reads the question and a passage together. Reads about 512 tokens. */
export class CloudflareReranker implements Reranker {
  readonly model = RERANK_MODEL;

  constructor(private readonly creds: Credentials) {}

  async rerank(query: string, texts: string[]): Promise<{ scores: number[]; usage: Usage }> {
    if (texts.length === 0) return { scores: [], usage: usageOf(this.model, undefined) };
    const result = await run<{ response: { id: number; score: number }[]; meta?: Meta }>(
      this.creds,
      RERANK_MODEL,
      {
        query,
        contexts: texts.map((text) => ({ text })),
      },
    );
    const scores = new Array<number>(texts.length).fill(0);
    for (const r of result.response) scores[r.id] = r.score;
    return { scores, usage: usageOf(this.model, result.meta) };
  }
}

/** Neuron prices per million tokens, from Cloudflare's pricing page (2026-12). */
const NEURON_PRICES: Record<string, { in: number; out: number }> = {
  '@cf/google/gemma-4-26b-a4b-it': { in: 9091, out: 27273 },
  '@cf/zai-org/glm-4.7-flash': { in: 5500, out: 36400 },
};

export function cloudflareChat(creds: Credentials, model: string): ChatModel {
  const price = NEURON_PRICES[model] ?? { in: 10_000, out: 30_000 };
  return new OpenAiCompatChat({
    id: `cloudflare:${model}`,
    baseUrl: `${baseUrl(creds)}/v1`,
    apiKey: creds.apiToken,
    model,
    // Gemma spends ~130 hidden "reasoning" tokens even on a one-line answer.
    // Grounded quoting does not need it, and output tokens are the costly part.
    extraBody: { chat_template_kwargs: { enable_thinking: false } },
    estimateNeurons: (tin, tout) => (tin * price.in + tout * price.out) / 1_000_000,
  });
}
