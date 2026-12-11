import { env } from '../env';
import { logger } from '../logger';
import { cloudflareChat, CloudflareEmbedder, CloudflareReranker } from './cloudflare';
import { fakeAi } from './fake';
import { OpenAiCompatChat } from './openaiCompat';
import { CapacityError, ProviderError } from './types';
import type { AiStack, ChatModel, ChatResult } from './types';

export * from './types';

function build(): AiStack {
  if (env.AI_PROVIDER === 'fake') return fakeAi();

  const creds = { accountId: env.CLOUDFLARE_ACCOUNT_ID!, apiToken: env.CLOUDFLARE_API_TOKEN! };
  const chat: ChatModel[] = [];

  // Groq is optional. When a key is present its models answer first and
  // Cloudflare becomes the fallback.
  if (env.GROQ_API_KEY) {
    for (const model of env.GROQ_MODELS.split(',')
      .map((m) => m.trim())
      .filter(Boolean)) {
      chat.push(
        new OpenAiCompatChat({
          id: `groq:${model}`,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: env.GROQ_API_KEY,
          model,
        }),
      );
    }
  }
  chat.push(cloudflareChat(creds, env.ANSWER_MODEL));

  return { embedder: new CloudflareEmbedder(creds), reranker: new CloudflareReranker(creds), chat };
}

export const ai: AiStack = build();

/**
 * Try each answer model in turn. A model that is out of quota, rate-limited or
 * failing is skipped. Once a model has started streaming we stay with it, so
 * the user never sees two half-answers stitched together (the caller enforces
 * this by not retrying after the first piece of text).
 */
export async function chatWithFailover(
  run: (model: ChatModel) => Promise<ChatResult>,
  models: ChatModel[] = ai.chat,
): Promise<ChatResult> {
  let lastError: unknown;
  for (const model of models) {
    try {
      return await run(model);
    } catch (err) {
      lastError = err;
      // Any provider-side failure (quota, rate limit, outage, retired model)
      // moves on to the next model. Anything else is our bug: surface it.
      if (!(err instanceof CapacityError || err instanceof ProviderError)) throw err;
      logger.warn(
        { model: model.id, err: (err as Error).message },
        'answer model failed, trying next',
      );
    }
  }
  throw lastError ?? new CapacityError();
}
