-- Local development only. Creates the two roles the app uses:
--   docurag_owner  owns the tables and runs migrations
--   docurag_app    what the API connects as: no ownership, no BYPASSRLS,
--                  so row-level security applies to every query it makes.
CREATE ROLE docurag_owner LOGIN PASSWORD 'docurag_owner';
CREATE ROLE docurag_app LOGIN PASSWORD 'docurag_app';

ALTER DATABASE docurag OWNER TO docurag_owner;
CREATE DATABASE docurag_test OWNER docurag_owner;

\connect docurag
CREATE EXTENSION IF NOT EXISTS vector;
\connect docurag_test
CREATE EXTENSION IF NOT EXISTS vector;
