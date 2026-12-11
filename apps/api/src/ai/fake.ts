import type {
  AiStack,
  ChatMessage,
  ChatModel,
  ChatResult,
  Embedder,
  Reranker,
  Usage,
} from './types';

/**
 * Deterministic stand-ins for the AI providers, used by tests and CI so the
 * whole pipeline runs without network access or API keys. They are crude but
 * behave like the real thing in the ways the tests care about: similar texts
 * get similar vectors, relevant passages score higher, and answers quote the
 * passage they came from.
 */

const zero = (model: string): Usage => ({ model, tokensIn: 0, tokensOut: 0, neurons: 0 });

const STOP = new Set(
  'a an and are as at be by for from has have how in is it its of on or that the this to was what when where which who will with does do did'.split(
    ' ',
  ),
);

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w));
}

function hash(word: string): number {
  let h = 2166136261;
  for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
  return h >>> 0;
}

class FakeEmbedder implements Embedder {
  readonly model = 'fake-embedder';
  readonly dimensions = 1024;

  async embed(texts: string[]) {
    const vectors = texts.map((text) => {
      const v = new Array<number>(this.dimensions).fill(0);
      for (const w of words(text)) v[hash(w) % this.dimensions]! += 1;
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
    return { vectors, usage: zero(this.model) };
  }
}

function overlap(query: string, text: string): number {
  const q = new Set(words(query));
  if (q.size === 0) return 0;
  const t = new Set(words(text));
  let hit = 0;
  for (const w of q) if (t.has(w)) hit += 1;
  return hit / q.size;
}

class FakeReranker implements Reranker {
  readonly model = 'fake-reranker';

  async rerank(query: string, texts: string[]) {
    return { scores: texts.map((t) => overlap(query, t)), usage: zero(this.model) };
  }
}

class FakeChat implements ChatModel {
  readonly id = 'fake-chat';

  async complete(messages: ChatMessage[]): Promise<ChatResult> {
    return { text: this.reply(messages), usage: zero(this.id) };
  }

  async stream(messages: ChatMessage[], onText: (delta: string) => void): Promise<ChatResult> {
    const text = this.reply(messages);
    // Emit in small pieces so stream parsing is exercised.
    for (let i = 0; i < text.length; i += 7) onText(text.slice(i, i + 7));
    return { text, usage: zero(this.id) };
  }

  private reply(messages: ChatMessage[]): string {
    const system = messages.find((m) => m.role === 'system')?.content ?? '';
    const user = messages.findLast((m) => m.role === 'user')?.content ?? '';

    if (system.includes('TASK: rewrite')) {
      return (
        user
          .split('\n')
          .findLast((l) => l.trim().length > 0)
          ?.replace(/^.*?:\s*/, '') ?? user
      );
    }
    if (system.includes('TASK: overview')) {
      return JSON.stringify({
        summary: 'A test document.',
        docType: 'document',
        keyPoints: ['Contains test content.'],
        parties: [],
        dates: [],
        amounts: [],
        suggestedQuestions: ['What is this document about?'],
      });
    }

    // TASK: answer — pick the passage that best matches the question and quote it.
    const question = user.slice(user.lastIndexOf('Question:') + 9).trim();
    const passages = [
      ...user.matchAll(/^\[(\d+)\] \(.*?\)\n([\s\S]*?)(?=\n\n\[\d+\] \(|\n\nQuestion:)/gm),
    ].map((m) => ({
      n: Number(m[1]),
      text: (m[2] ?? '').trim(),
    }));
    let best: { n: number; text: string } | undefined;
    let bestScore = 0;
    for (const p of passages) {
      const s = overlap(question, p.text);
      if (s > bestScore) {
        best = p;
        bestScore = s;
      }
    }
    if (!best || bestScore < 0.34) return 'NOT_FOUND';
    const sentence =
      best.text
        .split(/(?<=[.!?])\s+|\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .sort((a, b) => overlap(question, b) - overlap(question, a))[0] ?? best.text;
    const quote = sentence.replace(/"/g, '').slice(0, 160);
    return `According to your document: ${sentence} [${best.n}: "${quote}"]`;
  }
}

export function fakeAi(): AiStack {
  return { embedder: new FakeEmbedder(), reranker: new FakeReranker(), chat: [new FakeChat()] };
}
