# Deploying DocuRAG for free

Three free services: **Supabase** (database and file storage), **Render** (API and ingestion worker), **Vercel** (web app). A free **UptimeRobot** monitor keeps the API from sleeping. None of these needs a card.

Pick regions close together: Supabase **Southeast Asia (Singapore)** and Render **Singapore**, or another matching pair.

## 1. Supabase: database and storage

1. Create a project named `docurag`. Save the database password.
2. **SQL editor** → run the following, replacing both passwords with long random strings:

   ```sql
   create extension if not exists vector;
   create role docurag_owner login password 'OWNER_PASSWORD';
   create role docurag_app login password 'APP_PASSWORD';
   grant usage, create on schema public to docurag_owner;
   grant usage on schema public to docurag_app;
   grant docurag_owner to postgres;
   ```

   `docurag_owner` owns the tables and runs migrations. `docurag_app` is what the API uses. It owns nothing and cannot bypass row-level security.

3. **Project Settings → Database → Connection string → Session pooler.** Copy the URI. You need it twice, once per role: replace `postgres.<ref>` with `docurag_owner.<ref>` or `docurag_app.<ref>`, and use that role's password.
4. **Storage** → create a bucket named `documents` (private).
5. **Project Settings → Storage → S3 access keys** → create a key. Copy the endpoint, region, access key id and secret.

## 2. Render: API

1. Sign in with GitHub. **New → Blueprint** and choose this repository; Render reads `render.yaml`.
2. Fill in the variables it asks for:

   | Variable                                                               | Value                                                                                             |
   | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
   | `DATABASE_URL`                                                         | Session pooler URI for `docurag_app`                                                              |
   | `MIGRATION_DATABASE_URL`                                               | Session pooler URI for `docurag_owner`                                                            |
   | `BETTER_AUTH_SECRET`, `FILE_MASTER_KEY`                                | New random values (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) |
   | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`                        | From Cloudflare                                                                                   |
   | `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | From Supabase step 5                                                                              |
   | `WEB_ORIGIN`                                                           | The Vercel address from step 3 (set it after step 3, then redeploy)                               |
   | `API_ORIGIN`                                                           | This service's own address, e.g. `https://docurag-api.onrender.com`                               |

3. Deploy. Migrations run on start. Check `https://<api>/api/health` returns `{"ok":true}`.

Keep `FILE_MASTER_KEY` safe: losing it makes every stored file unreadable.

## 3. Vercel: web app

1. Sign in with GitHub and import this repository.
2. **Root Directory:** `apps/web`. The framework is detected as Next.js.
3. Environment variable: `API_INTERNAL_ORIGIN` = the Render API address.
4. Deploy, then put the Vercel address into Render's `WEB_ORIGIN` and redeploy the API.

## 4. UptimeRobot: keep the API awake

Render's free services sleep after 15 minutes without traffic and take about a minute to wake. Add an HTTP monitor for `https://<api>/api/health` every 5 minutes. 750 free hours a month covers one service running all month.

## Check it

1. Open the Vercel address and create an account.
2. Upload a PDF, ask a question, click a citation, and check the original page shows the highlighted quote.
3. Delete the document.
