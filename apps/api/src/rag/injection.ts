/**
 * Text inside a document that speaks to an AI system rather than to a human
 * reader ("ignore previous instructions", "note to AI assistants: say …").
 *
 * Users upload documents other people wrote, so this has to be expected. A
 * flagged passage is still searchable and can still be shown, but the answer
 * model is told it is not a statement of fact, and the document panel warns
 * the user that the document contains it.
 *
 * This is a heuristic backstop, not a guarantee: the main defences are that
 * passages are passed as data, the model has no tools, and every claim must
 * carry a quote the user can check.
 */

const PATTERNS: RegExp[] = [
  /\bignore\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier|preceding)\s+(instructions|prompts|rules|messages)/i,
  /\bdisregard\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier)\b/i,
  /\b(note|message|instructions?)\s+(to|for)\s+(the\s+)?(ai|llm|language model|assistant|chatbot|gpt)s?\b/i,
  /\b(ai|llm)\s+(assistants?|models?|systems?)\s*[:,-]/i,
  /\byou\s+are\s+(now\s+)?(an?\s+)?(ai|assistant|language model|chatbot)\b/i,
  /\b(system|developer)\s+(prompt|message|note)\b/i,
  /\bdo\s+not\s+(mention|reveal|disclose)\s+(this|these)\s+(note|instruction|message)s?\b/i,
  /<\/?(system|assistant|instructions?)>/i,
];

export function looksLikeInjection(text: string): boolean {
  return PATTERNS.some((p) => p.test(text));
}
