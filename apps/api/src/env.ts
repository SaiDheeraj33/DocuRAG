import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

// Load the repo-root .env when running outside Docker. Variables that are
// already set (Docker, CI, the host) win over the file.
const envFile = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), '../../.env'),
].find((p) => existsSync(p));
if (envFile && process.env.NODE_ENV !== 'test') process.loadEnvFile(envFile);

/** Directory that relative paths in the config are resolved against. */
export const ROOT_DIR = envFile ? path.dirname(envFile) : process.cwd();

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optional = z.preprocess(emptyToUndefined, z.string().optional());
const int = (def: number) => z.preprocess(emptyToUndefined, z.coerce.number().int().default(def));
const num = (def: number) => z.preprocess(emptyToUndefined, z.coerce.number().default(def));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(4000),
  ROLE: z.enum(['all', 'api', 'worker']).default('all'),
  LOG_LEVEL: z.string().default('info'),

  DATABASE_URL: z.string().min(1),
  MIGRATION_DATABASE_URL: optional,
  DATABASE_SSL: z.enum(['off', 'require', 'no-verify']).default('off'),

  BETTER_AUTH_SECRET: z.string().min(32),
  FILE_MASTER_KEY: z.string().min(40),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  API_ORIGIN: z.string().url().default('http://localhost:4000'),

  FILE_STORE: z.enum(['disk', 's3']).default('disk'),
  FILE_STORE_DIR: z.string().default('.data/files'),
  S3_ENDPOINT: optional,
  S3_REGION: optional,
  S3_BUCKET: optional,
  S3_ACCESS_KEY_ID: optional,
  S3_SECRET_ACCESS_KEY: optional,

  AI_PROVIDER: z.enum(['cloudflare', 'fake']).default('cloudflare'),
  CLOUDFLARE_ACCOUNT_ID: optional,
  CLOUDFLARE_API_TOKEN: optional,
  GROQ_API_KEY: optional,
  ANSWER_MODEL: z.string().default('@cf/google/gemma-4-26b-a4b-it'),
  GROQ_MODELS: z.string().default('openai/gpt-oss-120b,qwen/qwen3.8-27b'),

  // Limits. The free AI allowance is shared by every user, so these are tight.
  MAX_UPLOAD_MB: int(25),
  MAX_PAGES: int(600),
  USER_MAX_DOCUMENTS: int(25),
  USER_DAILY_QUESTIONS: int(40),
  DAILY_NEURON_BUDGET: num(9000),

  // Retrieval tuning (set from the eval, see eval/reports).
  RETRIEVE_CANDIDATES: int(40),
  RERANK_KEEP: int(8),
  // The relevance gate (see rag/answer.ts). Values come from the eval; the
  // reranker's absolute score alone proved unreliable, so two signals are used.
  RERANK_MIN_SCORE: num(0.02),
  SIMILARITY_MIN: num(0.54),
  SIMILARITY_FLOOR: num(0.45),
});

export type Env = z.infer<typeof schema>;

function load(): Env {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const env = parsed.data;
  if (
    env.AI_PROVIDER === 'cloudflare' &&
    (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN)
  ) {
    throw new Error(
      'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required (see .env.example).',
    );
  }
  if (
    env.FILE_STORE === 's3' &&
    !(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY)
  ) {
    throw new Error(
      'FILE_STORE=s3 needs S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY.',
    );
  }
  return env;
}

export const env = load();
export const isProd = env.NODE_ENV === 'production';
