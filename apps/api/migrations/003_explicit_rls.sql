-- State every table's row-level-security setting explicitly.
--
-- Some hosts change it behind our back: Supabase has an event trigger
-- (`ensure_rls`) that enables RLS on every new table in `public`. On a table
-- with no policy that blocks every row, which broke sign-up in production.
--
-- These tables are deliberately not per-user:
--   user, session, account, verification  Better Auth must read and write them
--                                         before a user is known (sign-in).
--   jobs                                  holds ids only, no content; the worker
--                                         reads across users and sets the owner
--                                         before touching any content.
-- The app role still has no access to schema_migrations.
alter table "user" disable row level security;
alter table session disable row level security;
alter table account disable row level security;
alter table verification disable row level security;
alter table jobs disable row level security;
