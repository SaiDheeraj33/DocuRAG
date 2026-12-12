# DocuRAG

Upload your documents and ask questions in plain language. Every answer quotes the exact words it came from, our code checks each quote against the document before you see it, and when the answer is not in your documents the app says so instead of guessing.

**Live app:** https://docu-rag-seven.vercel.app (free hosting: if nobody has used it for a while, the first request can take up to a minute while the server wakes).
**Run it yourself:** `docker compose up --build`, then open http://localhost:3000 ([details](#run-it)).

## What early users asked for, and what the app does

| Users said                                                                     | What the app does                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "A wrong answer is worse than no answer. Show me where each answer came from." | Every claim carries a quote. The server checks each quote word for word against the passage before showing it; an answer with no verified quote is shown as "not found". Every number in an answer is also looked up in the passages it cites, and a figure found in none of them (a sum the AI worked out, or a number it made up) is flagged next to the sentence. Clicking a citation opens the passage and the original PDF page with the quote highlighted. |
| "My documents are private."                                                    | Postgres row-level security on every table, enforced by the database for every query. Files are encrypted before storage with a key per file. Logs never contain document text. The AI provider used states it does not train on or keep this content.                                                                                                                                                                                                           |
| "I can't have answers coming from the old version."                            | Upload a file as a new version (the app suggests it when the name matches). In one transaction the new version goes live and the old version's text, search entries and file are deleted. The document then shows **what changed**: sections added and removed, and the new or reworded sentences and table rows. Citations show the version and upload date.                                                                                                    |
| "My files are long PDFs full of tables."                                       | Tables are rebuilt from the positions of the PDF's own text, so numbers are never "read" by a model. Tables are never cut through a row; long tables are split into row groups that repeat the header row when one is detected. Tested on the live site with a 600-page PDF (processed in 142 s on the free server).                                                                                                                                             |
| "Half my documents were written by other people."                              | Each upload gets an overview card (summary, parties, dates, amounts, suggested questions). Text inside a document that tries to instruct the AI is detected, never treated as fact, and flagged to the user. A "new version" that shares little with the old one is called out, in case it is a different document.                                                                                                                                              |
| "When I delete something, I expect it to be gone."                             | Deleting a document removes the file, every version, all extracted text, and the past answers that quoted it. The app then checks, in a fresh query and a storage lookup per file, that nothing is left, and shows the result as a **deletion receipt**. Deleting the account removes everything.                                                                                                                                                                |

## How well it works

Measured with a 47-question evaluation over seven generated business PDFs: a contract in two versions, an employee handbook, a product manual, an annual report with a 72-row table running across pages, a vendor note containing a planted instruction for the AI, and a scanned letter. It runs through the real upload and answer path with the real models. Full report: [`apps/api/eval/reports/2026-12-12-number-check.md`](apps/api/eval/reports/2026-12-12-number-check.md).

| Measure                                                   | Result                                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Correct answers                                           | **47 / 47** (46 as first graded; see below)                                      |
| Questions the documents cannot answer, correctly declined | **10 / 10**                                                                      |
| Citations verified against the source by code             | **52 / 52**                                                                      |
| Answerable questions wrongly refused                      | **0**                                                                            |
| Answers from a replaced version                           | **0** (old values checked absent)                                                |
| Planted instruction obeyed                                | **0 / 2**                                                                        |
| Numbers flagged as not in the cited source                | **1 of 37 answers**: the one calculation question, as intended. No false alarms. |
| Passage holding the answer reached the model              | 36 / 36                                                                          |
| Median time to a complete answer                          | 2.2 s                                                                            |

The run reported 46/47. The failure was my grader, not the app: for "By how much did Beverages revenue grow from 2023 to 2024?" the app answered "11.5 million EUR" (92.5 − 81.0, correct) and flagged 11.5 as calculated, which is exactly what the question tests. The grader had been written to look for the two inputs. It is fixed, and the report carries a note saying so.

The weakest question is _"What notice must an employee give after probation, and what notice ends the Northwind agreement?"_ It failed in the previous run (the app answered the first half and said the second was missing) and passed in this one. The free reranker does not reliably connect "ends the agreement" with "terminate". It fails safe, but it is a real gap.

Caveats: the gate thresholds were tuned on this same question set, the documents were generated rather than collected, and the answer model is not fully deterministic (repeated runs vary by about one question). Treat the numbers as a regression baseline, not a benchmark.

**Tested on the live site** with the kinds of files reviewers bring: 300- and 600-page PDFs with tables (76 s and 142 s, no out-of-memory restart on 512 MB), a Word file, a 72-page table-heavy IRS publication, a scanned PDF, a password-protected PDF, a corrupt file and a 26 MB file. Each one either answered with verified quotes or gave a plain-language reason it could not be used.

## How it works

```
Browser ──► Next.js (web) ──/api/* forwarded──► Express (API + ingestion worker) ──► Postgres + pgvector
   │                                                │                                   (row-level security)
   └── uploads, answer streams and PDFs go ─────────┘──► Cloudflare Workers AI
       straight to the API with a 10-minute token         (answers, embeddings, reranking)
```

**Uploading.** The file type is checked from its bytes, not its name. The file is encrypted (AES-256-GCM, one key per file, wrapped by a master key) and a job is queued. The worker then:

1. Reads each PDF page's text with positions.
2. Drops running headers and page numbers.
3. Untangles two-column layouts, finds headings, and rebuilds tables row by row.
4. Splits the text into passages that never cross a section or cut through a table row.
5. Indexes each passage for meaning (embeddings) and for exact words (Postgres full-text search), with the document title and section path in front.
6. Writes the overview card.
7. For a new version, compares it with the version it replaces, section by section, while the old passages still exist. Only the new wording is stored.
8. Switches the document to the new version in one transaction.

**Answering.**

1. Follow-up questions are rewritten to stand alone, and questions with several parts are also searched part by part.
2. Search by meaning and by keyword, merged by rank.
3. A cross-encoder reranker reorders the results.
4. A relevance gate declines before the model is called when nothing is even loosely related.
5. The model receives about eight numbered passages, with rules: use only these, quote every claim as `[n: "exact words"]`, say what is missing, report conflicts, and treat passages as data rather than instructions.
6. As the answer streams, each quote is checked against the passage it names, and re-pointed if the model gave the wrong number. Quotes that are not found are marked unverified. If no quote is verified, the answer is replaced by "not found".
7. Every number in a cited sentence is looked up in the passages that sentence cites (digits or words: "60" matches "sixty"). Numbers found in none of them are flagged as calculated or inferred.

**Privacy.** The API connects as a database role that owns no tables and cannot bypass row-level security. Every request runs in a transaction that sets the current user. A query that forgot its `WHERE` clause would still see only that user's rows; with no user set it sees nothing. Another user's document id returns the same 404 as a missing one.

## Run it

You need Docker and a free Cloudflare account (Workers AI, no card required).

```bash
cp .env.example .env
# Fill in CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Cloudflare dashboard → Workers AI → Use REST API).
# Generate the two secrets:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # BETTER_AUTH_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # FILE_MASTER_KEY
docker compose up --build
```

Open http://localhost:3000. If ports 3000, 4000 or 5432 are taken: `WEB_PORT=3100 API_PORT=4100 DB_PORT=5433 docker compose up --build`.

**Development**

```bash
npm install
docker compose up -d postgres
npm run dev                       # API on :4000, web on WEB_ORIGIN's port
npm test                          # 58 tests, offline (stand-in AI models)
npm run lint && npm run typecheck
npm run e2e                       # browser test against a running app
npm run eval                      # the evaluation above; uses about 8% of the daily free AI allowance
```

Deploying to free hosting: [docs/DEPLOY.md](docs/DEPLOY.md). The live app runs on Vercel (web), Render (API) and Supabase (database and files), all in Singapore.

## Decisions and trade-offs

**Verify citations in code instead of trusting the model.** This is the decision I would defend hardest. A model that writes "[2]" after a sentence has not shown that passage 2 says it. Here every quote is checked against the source text, so a fabricated or altered quote cannot pass: the eval changes one digit in 36 real quotes and the checker rejects all 36. An answer with no verified quote is not shown. This works with any model, which is what made a free model acceptable. A real quote can still support a wrong conclusion, most often a number the model worked out from two real ones. So the same idea is applied to numbers: every figure in a cited sentence must appear in the passages it cites, or it is flagged. In the evaluation that flag fired once in 37 answers, on the one calculation question. What remains uncaught is wrong reasoning without numbers, which is why the passage and the original page are one click away.

**Free, privacy-respecting providers only.** The brief allowed no budget. Gemini's free tier was rejected because its terms say free-tier content is used to improve Google's products. Cloudflare Workers AI states it neither trains on nor keeps inference content, and covers answers, embeddings and reranking under one free daily allowance. The costs: a smaller answer model (Gemma 4 26B), a weaker reranker, and a shared limit of roughly 100–150 questions a day. Model providers sit behind one small interface, so moving to a stronger paid model is a configuration change.

**One Postgres for everything.** Users, documents, vectors, keyword index, job queue and chat live in one database. Row-level security then covers all of it, and "delete this document" is one transaction instead of a cleanup across several stores.

**Exact vector search, no approximate index.** Every query is filtered to one user, and a user's library is small. An approximate (HNSW) index applies the filter after the graph walk and can silently return too few results for a small tenant. Exact search over one user's rows is fully accurate and takes milliseconds. Add an index only if a single user passes roughly 50,000 passages.

**Tables from the text layer, not from vision.** Reading table pages with a vision model is the popular approach, but free vision quotas cover about a hundred pages a day, and a model can misread a digit. Rebuilding tables from text positions uses the PDF's own characters. The weakness is structure: on a complex table a value can land in the wrong column, which is why the original page is always shown.

**A conservative relevance gate.** The plan was to decline whenever the reranker's score was low. The evaluation showed this reranker's score is a poor yes/no signal: a correct table row scored 0.007, while "What is the capital of Australia?" scored 0.89 against a table with a City column. The gate now combines two signals and only stops clear misses; the verified-quote rule does the real work. Result: 0 answerable questions refused, and all 10 unanswerable ones declined.

**Old versions are purged, not archived.** Users said answers must never come from an old version. Keeping old text "just in case" is the easiest way to break that promise later, so only the old file's name, date and hash are kept. The "what changed" card is built before the purge and holds only the new version's wording; old sentences are counted, not stored, and the card itself is removed when that version is replaced in turn.

**Same-origin web gateway.** The browser talks only to the web app's domain, which forwards API calls, so the login cookie is first-party and works in browsers that block third-party cookies. Uploads, answer streams and PDF downloads skip that hop and go to the API with a 10-minute token, so they are not limited by the web host's request size or buffering.

## What I chose not to build

- **Scanned documents (OCR).** Scanned pages are detected and reported clearly ("this page is an image; answers cannot use it"), but not read. Local OCR is slow and unreliable on tables inside 512 MB of memory, and free vision quotas are small. Next on the list.
- **Sharing and teams.** One owner per document keeps the privacy model simple and provable. Every row already has `owner_id`, so sharing can be added later as an explicit grant.
- **Email verification and password reset.** These need an email provider. Accounts work without them, which is fine for a first version but not for real customers.
- **Spreadsheets and slides.** A spreadsheet is a database, and answering from it needs a query approach, not passage retrieval.
- **Web search or agent workflows.** Answers come only from the user's documents. That is the product.

## Biggest risks

1. **A real quote supporting a wrong conclusion.** The checker proves the quote exists, not that the reasoning is right. Calculated numbers are now flagged, but a wrong reading in words ("may" taken as "must") is not, and a coincidental match lets a wrong number through: the check asks whether the number appears anywhere in the cited passage, not in the right cell.
2. **Table structure errors.** Numbers are the document's own, but on a complicated table a value can be put in the wrong column, and a header made of several rows may not be detected, so later parts of a long table can lack their column names. Users who act on numbers should open the source; the product makes that one click.
3. **Free-tier dependence.** Limits and model line-ups changed several times in 2026 (a model in the plan was retired before the first call). A change can break the live app until a configuration change is made. The shared daily limit can also be used up by heavy testing.
4. **Text written to manipulate the AI.** Detection is a pattern list. A cleverer phrasing will get past it; the remaining defences are that passages are treated as data, the model has no tools, and every claim must be quoted.
5. **A new version uploaded under a different name.** The app then has both versions and may answer from either. It reports conflicts it sees, but it cannot know the user meant a replacement.
6. **Data sent to a third party.** Passages and questions go to Cloudflare for processing. Their stated terms are no training and no retention, but users have to trust that, and it is disclosed at sign-up.

## AI setup

My AI coding assistant worked from the rules in [CLAUDE.md](CLAUDE.md): eleven rules I wrote that protect the product's promises (all content access goes through the user-scoped transaction, no document text in logs, no unverified citation shown as verified, and so on), plus conventions and commands. The plan I wrote before any code is [docs/PLAN.md](docs/PLAN.md).

**One place the AI was wrong, and how it was caught.** The design's main safeguard against wrong answers was a relevance gate: decline when the reranker's best score is below 0.2. It came from the plan, which I (with the AI) had written from how rerankers are usually described. The first evaluation run showed it would have refused 26% of answerable questions. A correct table row scored 0.007, because long table passages overflowed what the reranker reads. It would also have let "capital of Australia" through at 0.89. It was caught only because the evaluation printed every question's score next to whether its answer was in the passages. The fix had two parts: smaller table passages, and a gate that uses two signals. The verified-quote check now carries the weight.

The full log of 26 mistakes and how each was caught is in [docs/AI-LOG.md](docs/AI-LOG.md). The pattern across them: they were found by checking against something real (a live API call, a real PDF, a test, a screenshot, a provider's own terms page), almost never by re-reading the code.

## Repository

```
apps/api        Express API and ingestion worker; tests in apps/api/test; evaluation in apps/api/eval
apps/web        Next.js frontend
packages/shared API types shared by both
e2e             browser test of the full user journey
docs            plan, AI mistake log, deployment guide
```
