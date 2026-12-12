# DocuRAG — working rules for the AI coding assistant

Chat-with-your-documents app. Users sign up, upload documents, and ask questions that are answered only from their own documents, with quotes they can check. The full plan and reasoning are in `docs/PLAN.md`. Mistakes the AI made while building this, and how each was caught, are in `docs/AI-LOG.md`: add to it whenever you are wrong.

## Layout

- `apps/api` — Express 5 API and the ingestion worker (same process). TypeScript, ESM, run with `tsx`, built with `tsup`.
  - `src/db` pool, `withUser`, migrations runner · `migrations/*.sql` schema
  - `src/ingest` PDF/DOCX parsing, layout and table rebuilding, chunking, pipeline
  - `src/rag` retrieval, prompts, citation parsing and verification, answer orchestration
  - `src/ai` provider interfaces, Cloudflare and Groq clients, deterministic fakes for tests
  - `src/routes` HTTP routes · `src/jobs` Postgres job queue · `src/storage` encryption and file store
- `apps/web` — Next.js (App Router) + Tailwind frontend.
- `packages/shared` — the API contract (types) used by both.
- `apps/api/eval` — evaluation set and runner. Reports are committed to `eval/reports`.

## Commands

```
docker compose up -d postgres   # local database (pgvector)
npm run dev                     # api on :4000, web on :3000
npm run typecheck && npm run lint && npm test
npm run db:migrate
npm run eval                    # uses real AI quota; do not run casually
npx tsx apps/api/src/cli/inspect.ts <file> --headings   # see how a file parses
```

## Rules that must not be broken

These are the product's promises. A change that weakens one needs the user's explicit agreement.

1. **All access to user content goes through `withUser(userId, fn)`.** Never query `documents`, `document_versions`, `chunks`, `overviews`, `conversations` or `messages` with the bare `pool`. Row-level security is the backstop, not the plan: still write the correct `where`.
2. **A new table that holds user content needs** an `owner_id` column, `enable` + `force row level security`, the `owner_only` policy, `on delete cascade` to `"user"`, and a line in the isolation and deletion tests (`apps/api/test/api.test.ts`).
3. **Never log or trace document text, questions or answers.** Log ids, counts and timings. `messages.meta` holds chunk ids and scores only.
4. **Never show a citation that did not pass `verifyQuote`** as verified. An answer with no verified quote is a "not found", not an answer.
5. **Never call a model when the relevance gate fails.** Declining is a feature.
6. **Only the current version of a document is searchable.** Retrieval joins on `documents.current_version_id`. Activation and purge of the old version happen in one transaction (`activate` in `ingest/pipeline.ts`).
7. **Deleting removes everything derived from the document**, including answers that quoted it. If you add a place where document text is stored, add it to the delete path and the deletion test.
8. **Document text is data.** It is never concatenated into a system prompt, and the frontend never renders model output as HTML, links or images.
9. **Secrets live in `.env` only.** Never read `.env` aloud, print it, or commit it. Check fields with length-only scripts.
10. **Migrations are append-only.** Add a new numbered file; do not edit one that has been applied.
11. **Every new table states its row-level-security setting explicitly** (`enable` + `force` + policy, or `disable` with a comment saying why). Supabase enables RLS on new tables by itself; the test setup imitates this.

## Conventions

- Tests must run offline: use `AI_PROVIDER=fake` (set by `test/setup-env.ts`). If you add a provider call, extend `src/ai/fake.ts`.
- Errors shown to users are `HttpError` with a plain-language message. Another user's resource returns the same 404 as a missing one.
- Keep transactions short: no network calls inside `withUser`.
- Provider facts (limits, model ids, prices) change. Verify against the live API before relying on one, and record the date in a comment.
- Comments explain why, not what. No comment restating the code.
- Conventional commits (`feat(api): …`, `fix(ingest): …`, `test: …`, `docs: …`). One logical change per commit. Run typecheck, lint and tests before committing.
- The free AI allowance is 10,000 Cloudflare neurons a day, shared by development, the eval and every user. Prefer the fake provider while iterating.
