# Deploying DocuRAG for free

Four free accounts: **Supabase** (database and file storage), **Render** (API), **Vercel** (website) and **UptimeRobot** (keeps the API awake). None needs a card.

Order matters: Supabase → Render → Vercel → back to Render for one setting → UptimeRobot.

Keep a private note open while you work. You will collect values in it; never commit them or paste them in chat.

## 0. Generate four secrets

In any terminal with Node.js, run this four times:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Label them in your note: `OWNER_PASSWORD`, `APP_PASSWORD`, `BETTER_AUTH_SECRET`, `FILE_MASTER_KEY`.

For `FILE_MASTER_KEY` use a base64 value instead:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

`FILE_MASTER_KEY` encrypts every stored file. If it is lost, those files cannot be read.

## 1. Supabase: database and file storage

1. Go to supabase.com → **Start your project** → sign up.
2. **New project**. Name `docurag`. Click **Generate a password** for the database and save it in your note as `SUPABASE_DB_PASSWORD`. Region **Southeast Asia (Singapore)**. Plan **Free**. Create.
3. Wait until the project shows as ready (about two minutes).
4. **SQL Editor** (left sidebar) → **New query** → paste, replace the two passwords with yours, and **Run**:

   ```sql
   create extension if not exists vector;
   create role docurag_owner login password 'OWNER_PASSWORD';
   create role docurag_app login password 'APP_PASSWORD';
   grant usage, create on schema public to docurag_owner;
   grant usage on schema public to docurag_app;
   grant docurag_owner to postgres;
   ```

   You should see "Success. No rows returned".

5. **Turn off the automatic public API.** The app has its own API and does not use Supabase's. **Project Settings → Data API** → turn **Enable Data API** off → Save. This removes a route to the database that the app never needs.
6. **Connection string.** Click **Connect** (top of the page) → **Session pooler**. Copy the URI. It looks like:

   `postgresql://postgres.abcdefgh:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`

   Make two copies in your note:
   - `MIGRATION_DATABASE_URL`: change `postgres.abcdefgh` to `docurag_owner.abcdefgh`, and `[YOUR-PASSWORD]` to `OWNER_PASSWORD`.
   - `DATABASE_URL`: change `postgres.abcdefgh` to `docurag_app.abcdefgh`, and `[YOUR-PASSWORD]` to `APP_PASSWORD`.

7. **Storage** (left sidebar) → **New bucket** → name `documents` → leave **Public bucket** off → Create.
8. **Project Settings → Storage → S3 Connection**. Make sure S3 access is enabled. Copy **Endpoint** (`S3_ENDPOINT`) and **Region** (`S3_REGION`). Under **S3 Access Keys** → **New access key** → description `docurag-api` → Create. Copy **Access key ID** (`S3_ACCESS_KEY_ID`) and **Secret access key** (`S3_SECRET_ACCESS_KEY`). The secret is shown only once.

## 2. Render: the API

1. Go to render.com → **Get Started** → **GitHub**. When GitHub asks which repositories Render may see, allow **SaiDheeraj33/DocuRAG**.
2. **New** (top right) → **Blueprint** → choose **DocuRAG** → **Connect**. Render reads `render.yaml` and proposes one service, `docurag-api`, on the Free plan in Singapore.
3. It asks for the values marked secret. Fill them in:

   | Variable                                                               | Value                                                  |
   | ---------------------------------------------------------------------- | ------------------------------------------------------ |
   | `DATABASE_URL`                                                         | from your note                                         |
   | `MIGRATION_DATABASE_URL`                                               | from your note                                         |
   | `BETTER_AUTH_SECRET`                                                   | from your note                                         |
   | `FILE_MASTER_KEY`                                                      | from your note                                         |
   | `CLOUDFLARE_ACCOUNT_ID`                                                | the same value as in your local `.env`                 |
   | `CLOUDFLARE_API_TOKEN`                                                 | the same value as in your local `.env`                 |
   | `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | from your note                                         |
   | `API_ORIGIN`                                                           | `https://docurag-api.onrender.com`                     |
   | `WEB_ORIGIN`                                                           | `https://example.com` for now; you change it in step 4 |

4. **Apply**. The first build takes 5 to 10 minutes. Open the service and watch **Logs** until you see `api listening`.
5. Check the address at the top of the service page. If it is not exactly `https://docurag-api.onrender.com` (the name may have been taken), open **Environment**, set `API_ORIGIN` to the real address, and save.
6. Open `https://<your-api-address>/api/health` in a browser. It should show `{"ok":true}`.

If the logs show a database error, the usual cause is a typo in a connection string or password.

## 3. Vercel: the website

1. Go to vercel.com → **Sign Up** → **Continue with GitHub**. Allow access to **SaiDheeraj33/DocuRAG**.
2. **Add New… → Project** → **Import** next to DocuRAG.
3. **Root Directory** → **Edit** → choose `apps/web` → Continue. The framework preset should say **Next.js**. Leave the build settings as they are.
4. **Environment Variables**: name `API_INTERNAL_ORIGIN`, value your Render API address (e.g. `https://docurag-api.onrender.com`).
5. **Deploy** (about 2 to 4 minutes).
6. When it finishes, open the project and copy the **production domain** shown under **Domains**, for example `https://docurag.vercel.app`. Use this one, not the long address of a single deployment.

## 4. Back to Render: connect the two

1. Render → `docurag-api` → **Environment** → set `WEB_ORIGIN` to your Vercel production domain, with `https://` and no trailing slash.
2. **Save Changes**. Render redeploys by itself (a few minutes).

Until this is done, sign-up will fail with "Request origin not allowed". That is the security check working.

## 5. UptimeRobot: keep the API awake

Render's free plan puts the API to sleep after 15 minutes without visits, and waking takes about a minute. A ping every 5 minutes prevents that; 750 free hours a month is enough for one service all month.

1. Go to uptimerobot.com → **Register for FREE**.
2. **+ New monitor** → type **HTTP / website monitoring**.
3. URL: `https://<your-api-address>/api/health`. Interval: **5 minutes**.
4. **Create monitor**. It should turn green ("Up") within a few minutes.

## 6. Check it

1. Open your Vercel address → **Get started** → create an account.
2. Upload a PDF and wait for the overview card.
3. Ask a question, click a citation number, and check the highlighted quote on the original page.
4. Delete the document.
