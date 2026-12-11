import { describe } from './cloudflare';
import { CapacityError, ProviderError, withRetry } from './types';
import type { ChatMessage, ChatModel, ChatOptions, ChatResult, Usage } from './types';

interface Config {
  /** Shown in traces, e.g. "cloudflare:@cf/google/gemma-4-26b-a4b-it". */
  id: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Extra request fields, e.g. to switch off hidden reasoning. */
  extraBody?: Record<string, unknown>;
  /** Estimate neurons when the provider does not report them. */
  estimateNeurons?: (tokensIn: number, tokensOut: number) => number;
}

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  neurons?: number;
}

const REQUEST_TIMEOUT_MS = 90_000;

/**
 * Chat model behind an OpenAI-style `/chat/completions` endpoint. Cloudflare
 * Workers AI and Groq both speak this, so one client serves both.
 */
export class OpenAiCompatChat implements ChatModel {
  readonly id: string;

  constructor(private readonly cfg: Config) {
    this.id = cfg.id;
  }

  // Retrying is safe here: nothing reaches the user until a response arrives.
  private request(
    messages: ChatMessage[],
    stream: boolean,
    options: ChatOptions,
  ): Promise<Response> {
    return withRetry(() => this.requestOnce(messages, stream, options));
  }

  private async requestOnce(
    messages: ChatMessage[],
    stream: boolean,
    options: ChatOptions,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.cfg.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.cfg.model,
          messages,
          max_tokens: options.maxTokens ?? 900,
          temperature: 0,
          stream,
          ...this.cfg.extraBody,
        }),
        signal,
      });
    } catch (err) {
      throw new ProviderError(`${this.id}: request failed (${describe(err)})`, 503);
    }
    if (res.status === 429)
      throw new CapacityError(`${this.id}: rate limit or daily allowance reached`);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      // Cloudflare reports an exhausted free allowance with code 4006.
      if (
        /\b4006\b|daily free allocation|neurons/i.test(body) &&
        res.status >= 400 &&
        res.status < 500
      ) {
        throw new CapacityError(`${this.id}: daily allowance reached`);
      }
      throw new ProviderError(`${this.id}: HTTP ${res.status} ${body.slice(0, 200)}`, res.status);
    }
    return res;
  }

  private usage(raw: RawUsage | undefined): Usage {
    const tokensIn = raw?.prompt_tokens ?? 0;
    const tokensOut = raw?.completion_tokens ?? 0;
    const neurons = raw?.neurons ?? this.cfg.estimateNeurons?.(tokensIn, tokensOut) ?? 0;
    return { model: this.id, tokensIn, tokensOut, neurons };
  }

  async complete(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResult> {
    const res = await this.request(messages, false, options);
    const json = (await res.json()) as {
      choices?: { message?: { content?: string | null } }[];
      usage?: RawUsage;
    };
    return { text: json.choices?.[0]?.message?.content ?? '', usage: this.usage(json.usage) };
  }

  async stream(
    messages: ChatMessage[],
    onText: (delta: string) => void,
    options: ChatOptions = {},
  ): Promise<ChatResult> {
    const res = await this.request(messages, true, options);
    if (!res.body) throw new ProviderError(`${this.id}: empty stream`, 502);

    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let last: RawUsage | undefined;

    const handle = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let event: {
        choices?: { delta?: { content?: string | null } }[];
        usage?: RawUsage;
        x_groq?: { usage?: RawUsage };
      };
      try {
        event = JSON.parse(data);
      } catch {
        return; // a partial or non-JSON keep-alive line
      }
      const delta = event.choices?.[0]?.delta?.content;
      if (delta) {
        text += delta;
        onText(delta);
      }
      // The final chunk carries the totals for the whole response.
      const u = event.usage ?? event.x_groq?.usage;
      if (u && (u.prompt_tokens ?? 0) > 0 && (u.completion_tokens ?? 0) > 0) last = u;
    };

    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        handle(buffer.slice(0, nl).trimEnd());
        buffer = buffer.slice(nl + 1);
      }
    }
    if (buffer.trim()) handle(buffer.trim());

    return { text, usage: this.usage(last) };
  }
}
