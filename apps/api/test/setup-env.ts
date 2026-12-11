// Runs before every test file, before any application module is imported.
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const host = process.env.TEST_DB_HOST ?? 'localhost:5432';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `postgres://docurag_app:docurag_app@${host}/docurag_test`;
process.env.MIGRATION_DATABASE_URL = `postgres://docurag_owner:docurag_owner@${host}/docurag_test`;
process.env.BETTER_AUTH_SECRET = 'test-secret-test-secret-test-secret-test-secret';
process.env.FILE_MASTER_KEY ??= randomBytes(32).toString('base64');
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.API_ORIGIN = 'http://localhost:4000';
process.env.FILE_STORE = 'disk';
process.env.FILE_STORE_DIR = path.join(os.tmpdir(), 'docurag-test-files');
// Deterministic stand-ins for the AI providers: no network, no keys.
process.env.AI_PROVIDER = 'fake';
process.env.USER_MAX_DOCUMENTS = '5';
process.env.USER_DAILY_QUESTIONS = '50';
// With the fake models only the (fake) reranker score is meaningful: make the
// gate depend on it alone.
process.env.RERANK_MIN_SCORE = '0.34';
process.env.SIMILARITY_MIN = '1';
process.env.SIMILARITY_FLOOR = '0';
