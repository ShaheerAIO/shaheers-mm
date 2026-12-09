-- Staging tables for import-from-supabase.sql. Column lists match the \copy
-- queries in export-from-supabase.sh.
drop schema if exists supabase_export cascade;
create schema supabase_export;

create table supabase_export.auth_users (
  id              uuid primary key,
  email           text,
  created_at      timestamptz,
  last_sign_in_at timestamptz
);

create table supabase_export.profiles (
  id         uuid primary key,
  email      text,
  role       text,
  created_at timestamptz
);

create table supabase_export.workspaces (
  id             uuid primary key,
  name           text,
  data           jsonb,
  schema_version int,
  version        bigint,
  created_by     uuid,
  updated_by     uuid,
  created_at     timestamptz,
  updated_at     timestamptz
);

create table supabase_export.audit_log (
  id             bigint primary key,
  workspace_id   uuid,
  workspace_name text,
  action         text,
  version        bigint,
  user_id        uuid,
  user_email     text,
  created_at     timestamptz
);
