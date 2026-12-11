-- Application schema.
--
-- Privacy model: every table that holds user content carries owner_id and has
-- row-level security ENABLED and FORCED. The API connects as `docurag_app`,
-- which owns nothing and cannot bypass RLS, and sets `app.user_id` at the start
-- of each transaction. A query that forgets its WHERE clause still returns
-- only the current user's rows; with no user set it returns nothing.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'docurag_app') then
    raise exception 'Role "docurag_app" does not exist. Create it before migrating (see docs/DEPLOY.md).';
  end if;
end $$;

create extension if not exists vector;

-- ── Documents ────────────────────────────────────────────────────────────
create table documents (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null references "user" (id) on delete cascade,
  title text not null,
  current_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index documents_owner_idx on documents (owner_id, created_at desc);

create table document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents (id) on delete cascade,
  owner_id text not null references "user" (id) on delete cascade,
  version_no integer not null,
  filename text not null,
  mime text not null,
  bytes bigint not null,
  sha256 text not null,
  page_count integer,
  status text not null default 'uploaded'
    check (status in ('uploaded', 'processing', 'ready', 'failed', 'purged')),
  stage text,
  progress real not null default 0,
  error text,
  stats jsonb not null default '{}'::jsonb,
  -- Where the encrypted file lives, and its data key wrapped by the master key.
  -- Both are cleared when the version is purged.
  storage_key text,
  wrapped_key text,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  purged_at timestamptz,
  unique (document_id, version_no)
);
create index document_versions_owner_idx on document_versions (owner_id, sha256);

alter table documents
  add constraint documents_current_version_fk
  foreign key (current_version_id) references document_versions (id) on delete set null;

-- ── Searchable passages ──────────────────────────────────────────────────
create table chunks (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null references "user" (id) on delete cascade,
  document_id uuid not null references documents (id) on delete cascade,
  version_id uuid not null references document_versions (id) on delete cascade,
  ord integer not null,
  page_start integer not null,
  page_end integer not null,
  section_path text not null default '',
  kind text not null default 'text' check (kind in ('text', 'table')),
  content text not null,
  -- Title and section path in front of the content, for keyword search.
  search_text text not null,
  tsv_en tsvector generated always as (to_tsvector('english', search_text)) stored,
  tsv_simple tsvector generated always as (to_tsvector('simple', search_text)) stored,
  embedding vector(1024) not null
);
-- No ANN index on purpose: each query is filtered to one owner, whose corpus is
-- small, so an exact scan is fast and has perfect recall. See README.
create index chunks_owner_version_idx on chunks (owner_id, version_id, ord);
create index chunks_tsv_en_idx on chunks using gin (tsv_en);
create index chunks_tsv_simple_idx on chunks using gin (tsv_simple);

create table overviews (
  version_id uuid primary key references document_versions (id) on delete cascade,
  owner_id text not null references "user" (id) on delete cascade,
  document_id uuid not null references documents (id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);

-- ── Chat ─────────────────────────────────────────────────────────────────
create table conversations (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null references "user" (id) on delete cascade,
  title text not null default 'New chat',
  -- null = all documents; otherwise the documents this chat is limited to.
  scope_document_ids uuid[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_owner_idx on conversations (owner_id, updated_at desc);

create table messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations (id) on delete cascade,
  owner_id text not null references "user" (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  status text not null default 'ok'
    check (status in ('ok', 'not_found', 'capacity', 'error', 'redacted')),
  segments jsonb not null default '[]'::jsonb,
  citations jsonb not null default '[]'::jsonb,
  cited_document_ids uuid[] not null default '{}',
  -- Retrieval trace: chunk ids, scores, timings, model. Never document text.
  meta jsonb not null default '{}'::jsonb,
  redacted_at timestamptz,
  created_at timestamptz not null default now()
);
create index messages_conversation_idx on messages (conversation_id, created_at);
create index messages_cited_docs_idx on messages using gin (cited_document_ids);

-- ── Usage (quotas and the shared daily budget) ───────────────────────────
create table usage_events (
  id bigint generated always as identity primary key,
  owner_id text not null references "user" (id) on delete cascade,
  kind text not null,
  model text,
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  neurons double precision not null default 0,
  created_at timestamptz not null default now()
);
create index usage_events_owner_idx on usage_events (owner_id, kind, created_at);
create index usage_events_created_idx on usage_events (created_at);

-- ── Background jobs ──────────────────────────────────────────────────────
-- Holds ids only, never document content, so the worker may read it across
-- users. All content access inside a job runs with app.user_id set to the
-- job's owner, exactly like a request.
create table jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  owner_id text not null references "user" (id) on delete cascade,
  version_id uuid not null references document_versions (id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index jobs_queue_idx on jobs (status, run_after);

-- ── Row-level security ───────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array['documents', 'document_versions', 'chunks', 'overviews', 'conversations', 'messages']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy owner_only on %I using (owner_id = current_setting(''app.user_id'', true)) '
      || 'with check (owner_id = current_setting(''app.user_id'', true))', t);
  end loop;
end $$;

-- usage_events: enabled but not forced, so the definer function below (owned by
-- the table owner) can total across users while the app role still sees only
-- its current user's rows.
alter table usage_events enable row level security;
create policy owner_only on usage_events
  using (owner_id = current_setting('app.user_id', true))
  with check (owner_id = current_setting('app.user_id', true));

create function usage_neurons_today() returns double precision
language sql stable security definer set search_path = public as $$
  select coalesce(sum(neurons), 0)::double precision
  from usage_events
  where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
$$;

-- ── Privileges for the app role ──────────────────────────────────────────
grant usage on schema public to docurag_app;
grant select, insert, update, delete on all tables in schema public to docurag_app;
grant usage, select on all sequences in schema public to docurag_app;
revoke all on schema_migrations from docurag_app;
grant execute on function usage_neurons_today() to docurag_app;
