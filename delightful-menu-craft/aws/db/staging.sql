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

create table supabase_export.workspace_shares (
  id             uuid primary key,
  token          text,
  workspace_id   uuid,
  workspace_name text,
  snapshot       jsonb,
  schema_version int,
  created_by     uuid,
  created_at     timestamptz,
  expires_at     timestamptz,
  revoked_at     timestamptz,
  show_optional_modifiers boolean
);

create table supabase_export.share_feedback (
  id           bigint primary key,
  share_id     uuid,
  workspace_id uuid,
  item_id      bigint,
  item_name    text,
  menu_name    text,
  client_name  text,
  note         text,
  created_at   timestamptz,
  resolved_at  timestamptz,
  resolved_by  uuid,
  target_kind   text,
  target_ids    bigint[],
  target_labels text[],
  context       text,
  image_keys    text[],
  source        text
);

create table supabase_export.share_feedback_images (
  key        text primary key,   -- Supabase Storage path: <share id>/<random>.<ext>
  share_id   uuid,
  created_at timestamptz
);
