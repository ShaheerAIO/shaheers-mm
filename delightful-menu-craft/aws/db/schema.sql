-- =============================================================================
-- Menu Manager — Postgres schema for AWS (RDS / Aurora PostgreSQL 15+)
-- =============================================================================
-- Successor to ../../supabase/schema.sql. Same tables and the same rules, with
-- every Supabase-only piece replaced:
--
--   Supabase                         here
--   -------------------------------  ---------------------------------------------
--   auth.users                       public.users (ids carried over unchanged)
--   auth.uid()                       explicit p_caller argument on every function
--   RLS "any authenticated user"     the API authenticates; it may only EXECUTE
--                                    the functions below (role menu_api)
--   handle_new_user trigger          sign_in()
--   restrict_signup_to_aio hook      sign_in()
--   set-role / remove-user functions set_user_role() / remove_user()
--   client-side conditional UPDATEs  claim_workspace_lock(), save_workspace(), ...
--
-- The API's job per request is: verify the identity-provider token, call
-- sign_in(subject, email) to get the caller's user id (cacheable), then call
-- exactly one function below with that id as p_caller. Authorization rules
-- (admin-only, not-on-yourself) live here, so a bug in the API can't skip them.
--
-- Errors use SQLSTATE so the API can map them without parsing messages:
--   42501 insufficient_privilege   → 403
--   22023 invalid_parameter_value  → 400
--   P0002 no_data_found            → 404
--
-- Safe to re-run: guarded with `if not exists` / `or replace`.
-- =============================================================================

-- Users ----------------------------------------------------------------------
-- One row per person. `id` is the app's identity everywhere (created_by,
-- locked_by, ...). Rows migrated from Supabase keep their auth.users id and
-- start with idp_subject = null; sign_in() links them to the new identity
-- provider by email on first login.
create table if not exists public.users (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  idp_subject text unique,               -- Cognito `sub` / Entra `oid`
  created_at  timestamptz not null default now()
);
create unique index if not exists users_email_key on public.users (lower(email));

create table if not exists public.profiles (
  id         uuid primary key references public.users(id) on delete cascade,
  email      text,
  role       text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);

-- One JSON document per menu build -------------------------------------------
create table if not exists public.workspaces (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  data              jsonb not null default '{}'::jsonb,
  schema_version    int  not null default 15,
  version           bigint not null default 1,
  created_by        uuid references public.users(id) on delete set null,
  updated_by        uuid references public.users(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  locked_by         uuid references public.users(id) on delete set null,
  locked_by_email   text,
  locked_at         timestamptz,
  force_takeover_by uuid references public.users(id) on delete set null,
  force_takeover_at timestamptz
);

-- Immutable audit trail -------------------------------------------------------
create table if not exists public.audit_log (
  id             bigint generated always as identity primary key,
  workspace_id   uuid,
  workspace_name text,
  action         text not null,        -- 'create' | 'update' | 'delete'
  version        bigint,
  user_id        uuid,
  user_email     text,
  created_at     timestamptz not null default now()
);
create index if not exists audit_log_workspace_idx on public.audit_log (workspace_id);
create index if not exists audit_log_created_at_idx on public.audit_log (created_at desc);

-- =============================================================================
-- Acting user
-- =============================================================================
-- Every mutating function records its caller in a transaction-local setting so
-- the audit trigger can attribute the change. Nothing outside these functions
-- can set it, because menu_api can't run arbitrary SQL.
create or replace function public.app_act_as(p_user uuid)
returns void
language sql
as $$
  select set_config('app.user_id', coalesce(p_user::text, ''), true);
$$;

create or replace function public.app_current_user()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('app.user_id', true), '')::uuid;
$$;

create or replace function public.app_require_admin(p_caller uuid)
returns void
language plpgsql
stable
as $$
begin
  if not exists (select 1 from public.profiles where id = p_caller and role = 'admin') then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
end;
$$;

-- =============================================================================
-- Triggers
-- =============================================================================
create or replace function public.log_workspace_audit()
returns trigger
language plpgsql
as $$
declare
  v_uid   uuid := public.app_current_user();
  v_email text;
begin
  -- Lock claims, heartbeats and releases touch only the lock columns; logging
  -- them would add a row every few seconds per open editor.
  if tg_op = 'UPDATE'
     and new.version = old.version
     and new.name is not distinct from old.name
     and new.data is not distinct from old.data then
    return new;
  end if;

  select email into v_email from public.users where id = v_uid;

  if (tg_op = 'DELETE') then
    insert into public.audit_log (workspace_id, workspace_name, action, version, user_id, user_email)
    values (old.id, old.name, 'delete', old.version, v_uid, v_email);
    return old;
  elsif (tg_op = 'UPDATE') then
    insert into public.audit_log (workspace_id, workspace_name, action, version, user_id, user_email)
    values (new.id, new.name, 'update', new.version, v_uid, v_email);
    return new;
  else
    insert into public.audit_log (workspace_id, workspace_name, action, version, user_id, user_email)
    values (new.id, new.name, 'create', new.version, v_uid, v_email);
    return new;
  end if;
end;
$$;

drop trigger if exists workspaces_audit on public.workspaces;
create trigger workspaces_audit
  after insert or update or delete on public.workspaces
  for each row execute function public.log_workspace_audit();

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists workspaces_touch on public.workspaces;
create trigger workspaces_touch
  before update on public.workspaces
  for each row execute function public.touch_updated_at();

-- =============================================================================
-- Sign-in / provisioning
-- =============================================================================
-- Called with the verified token's subject and email. Rejects every domain but
-- aioapp.com, links a migrated user to the new identity provider by email, and
-- provisions first-time users as `member`.
--
-- An email already linked to a DIFFERENT subject is refused rather than
-- relinked: that means the Entra account was recreated (or the address was
-- reassigned), and silently handing the old account's role to it is the wrong
-- default. An admin removes the stale user from the Team screen, then the
-- person signs in fresh.
create or replace function public.sign_in(p_subject text, p_email text)
returns table (id uuid, email text, role text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_email text := lower(trim(p_email));
  v_id    uuid;
begin
  if coalesce(p_subject, '') = '' then
    raise exception 'Missing identity subject.' using errcode = '22023';
  end if;
  if v_email is null or split_part(v_email, '@', 2) <> 'aioapp.com' then
    raise exception 'Only aioapp.com accounts can use Menu Manager.' using errcode = '42501';
  end if;

  select u.id into v_id from public.users u where u.idp_subject = p_subject;

  if v_id is null then
    update public.users u
       set idp_subject = p_subject
     where lower(u.email) = v_email and u.idp_subject is null
    returning u.id into v_id;
  end if;

  if v_id is null then
    if exists (select 1 from public.users u where lower(u.email) = v_email) then
      raise exception 'This email is linked to a different Microsoft account. Ask an admin to remove the old user.'
        using errcode = '42501';
    end if;
    insert into public.users (email, idp_subject) values (v_email, p_subject)
    returning users.id into v_id;
  end if;

  update public.users u set email = v_email where u.id = v_id and u.email <> v_email;
  insert into public.profiles (id, email) values (v_id, v_email)
  on conflict (id) do update set email = excluded.email
  where profiles.email is distinct from excluded.email;

  return query select p.id, p.email, p.role from public.profiles p where p.id = v_id;
end;
$$;

-- =============================================================================
-- Workspaces
-- =============================================================================
create or replace function public.list_workspaces()
returns table (
  id uuid, name text, version bigint, updated_at timestamptz, updated_by uuid,
  created_by uuid, locked_by uuid, locked_by_email text, locked_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select w.id, w.name, w.version, w.updated_at, w.updated_by,
         w.created_by, w.locked_by, w.locked_by_email, w.locked_at
    from public.workspaces w
   order by w.updated_at desc;
$$;

create or replace function public.get_workspace(p_id uuid)
returns setof public.workspaces
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from public.workspaces where id = p_id;
$$;

create or replace function public.create_workspace(
  p_caller uuid, p_name text, p_data jsonb, p_schema_version int
)
returns table (
  id uuid, name text, version bigint, updated_at timestamptz, updated_by uuid,
  created_by uuid, locked_by uuid, locked_by_email text, locked_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Name cannot be empty' using errcode = '22023';
  end if;
  perform public.app_act_as(p_caller);
  return query
    insert into public.workspaces (name, data, schema_version, version, created_by, updated_by)
    values (trim(p_name), coalesce(p_data, '{}'::jsonb), p_schema_version, 1, p_caller, p_caller)
    returning workspaces.id, workspaces.name, workspaces.version, workspaces.updated_at,
              workspaces.updated_by, workspaces.created_by, workspaces.locked_by,
              workspaces.locked_by_email, workspaces.locked_at;
end;
$$;

create or replace function public.rename_workspace(p_caller uuid, p_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Name cannot be empty' using errcode = '22023';
  end if;
  perform public.app_act_as(p_caller);
  update public.workspaces set name = trim(p_name), updated_by = p_caller where id = p_id;
  if not found then
    raise exception 'Workspace not found' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.delete_workspace(p_caller uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.app_act_as(p_caller);
  delete from public.workspaces where id = p_id;
end;
$$;

-- Writes only if the caller holds the edit lock AND the row is still at the
-- version they loaded. outcome is 'saved' (with the new version), 'not_editor'
-- (someone else holds the lock — e.g. took over while the caller's laptop
-- slept) or 'conflict' (caller holds the lock but the version moved).
drop function if exists public.save_workspace(uuid, uuid, bigint, jsonb, int);
create function public.save_workspace(
  p_caller uuid, p_id uuid, p_expected_version bigint, p_data jsonb, p_schema_version int
)
returns table (outcome text, version bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_version bigint;
  v_holder  uuid;
begin
  perform public.app_act_as(p_caller);
  update public.workspaces w
     set data = p_data,
         schema_version = p_schema_version,
         version = p_expected_version + 1,
         updated_by = p_caller
   where w.id = p_id and w.version = p_expected_version and w.locked_by = p_caller
  returning w.version into v_version;

  if v_version is not null then
    return query select 'saved'::text, v_version;
    return;
  end if;

  select w.locked_by into v_holder from public.workspaces w where w.id = p_id;
  if v_holder is distinct from p_caller then
    return query select 'not_editor'::text, null::bigint;
  else
    return query select 'conflict'::text, null::bigint;
  end if;
end;
$$;

create or replace function public.get_workspace_version(p_id uuid)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select version from public.workspaces where id = p_id;
$$;

-- =============================================================================
-- Single-editor lock
-- =============================================================================
-- Lock bookkeeping is not a content change: the audit trigger skips it, so
-- these functions don't set the acting user.
create or replace function public.get_lock_state(p_id uuid)
returns table (locked_by uuid, locked_by_email text, locked_at timestamptz, force_takeover_by uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select w.locked_by, w.locked_by_email, w.locked_at, w.force_takeover_by
    from public.workspaces w
   where w.id = p_id;
$$;

-- Claim the lock if it is free, already the caller's, or stale. On success the
-- caller's locks on every other workspace are dropped (one active edit per user).
create or replace function public.claim_workspace_lock(
  p_caller uuid, p_id uuid, p_stale_after interval default interval '90 seconds'
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text;
begin
  select email into v_email from public.users where id = p_caller;

  update public.workspaces
     set locked_by = p_caller, locked_by_email = v_email, locked_at = now(),
         force_takeover_by = null, force_takeover_at = null
   where id = p_id
     and (locked_by is null or locked_by = p_caller or locked_at < now() - p_stale_after);
  if not found then
    return false;
  end if;

  update public.workspaces
     set locked_by = null, locked_by_email = null, locked_at = null,
         force_takeover_by = null, force_takeover_at = null
   where locked_by = p_caller and id <> p_id;
  return true;
end;
$$;

create or replace function public.release_workspace_lock(p_caller uuid, p_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.workspaces
     set locked_by = null, locked_by_email = null, locked_at = null,
         force_takeover_by = null, force_takeover_at = null
   where id = p_id and locked_by = p_caller;
$$;

create or replace function public.heartbeat_workspace_lock(p_caller uuid, p_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.workspaces set locked_at = now() where id = p_id and locked_by = p_caller;
$$;

-- Admin override, step 1: signal the current editor's tab to flush and release.
create or replace function public.request_force_takeover(p_caller uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.app_require_admin(p_caller);
  update public.workspaces
     set force_takeover_by = p_caller, force_takeover_at = now()
   where id = p_id;
end;
$$;

-- Admin override, step 2: take the lock unconditionally when the editor never
-- released (tab closed/offline). Admin-only here; on Supabase the flat RLS
-- policy let any signed-in user make this write.
create or replace function public.force_claim_workspace_lock(p_caller uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text;
begin
  perform public.app_require_admin(p_caller);
  select email into v_email from public.users where id = p_caller;
  update public.workspaces
     set locked_by = p_caller, locked_by_email = v_email, locked_at = now(),
         force_takeover_by = null, force_takeover_at = null
   where id = p_id;
  if not found then
    raise exception 'Workspace not found' using errcode = 'P0002';
  end if;
end;
$$;

-- =============================================================================
-- Team (roles & user management)
-- =============================================================================
create or replace function public.get_role(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select role from public.profiles where id = p_user;
$$;

create or replace function public.list_profiles()
returns table (id uuid, email text, role text, created_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id, p.email, p.role, p.created_at from public.profiles p order by p.created_at asc;
$$;

-- Refusing changes to your own role is the last-admin guard: the caller is an
-- admin and stays one, so the admin count can never reach zero.
create or replace function public.set_user_role(p_caller uuid, p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.app_require_admin(p_caller);
  if p_role is null or p_role not in ('admin', 'member') then
    raise exception 'role must be "admin" or "member".' using errcode = '22023';
  end if;
  if p_user = p_caller then
    raise exception 'You cannot change your own role. Ask another admin.' using errcode = '22023';
  end if;
  update public.profiles set role = p_role where id = p_user;
  if not found then
    raise exception 'No such user.' using errcode = 'P0002';
  end if;
end;
$$;

-- Not offboarding: an active Entra account can sign straight back in as a
-- member. Revoke access in Entra ID.
create or replace function public.remove_user(p_caller uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.app_require_admin(p_caller);
  if p_user = p_caller then
    raise exception 'You cannot remove your own account.' using errcode = '22023';
  end if;
  delete from public.users where id = p_user;
  if not found then
    raise exception 'No such user.' using errcode = 'P0002';
  end if;
end;
$$;

-- =============================================================================
-- Client preview links (frozen workspace snapshots + client feedback)
-- =============================================================================
-- A signed-in team member mints a link to a FROZEN COPY of a workspace. The
-- client who opens it is NOT signed in, so the API calls the token-gated
-- functions (get_workspace_share, add_share_feedback, add_share_feedback_image,
-- remove_share_feedback_image) without a caller. They
-- check the token, revocation and the 10-day expiry here. Knowing a token gets
-- you exactly one snapshot; there is no way to enumerate shares or read live
-- workspace data. Every other share function requires a known caller.
--
-- None of this writes to `workspaces`, so the audit trigger and the
-- optimistic-concurrency version are untouched by sharing.

-- gen_random_bytes() for tokens. Kept in its own schema (as on Supabase) so its
-- functions stay out of `public`, where menu_api's grants are managed. Creating
-- it on RDS needs the database owner (rds_superuser), which import-to-aws.sh uses.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.workspace_shares (
  id             uuid primary key default gen_random_uuid(),
  token          text not null unique,                 -- 256-bit random, base64url
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  workspace_name text not null,                        -- name at snapshot time
  snapshot       jsonb not null,                       -- copy of workspaces.data, frozen
  schema_version int  not null,                        -- store version the snapshot was written with
  created_by     uuid references public.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '10 days',
  revoked_at     timestamptz
);
create index if not exists workspace_shares_workspace_idx on public.workspace_shares (workspace_id);

-- Whether the link's kiosk preview starts with optional modifiers listed on the
-- item page. Added after launch; older links start with them hidden.
alter table public.workspace_shares
  add column if not exists show_optional_modifiers boolean not null default false;

create table if not exists public.share_feedback (
  id           bigint generated always as identity primary key,
  share_id     uuid not null references public.workspace_shares(id) on delete cascade,
  workspace_id uuid not null,          -- denormalized from the share, for listing per workspace
  item_id      bigint,                 -- null = general feedback (bigint: imported POS ids can be large)
  item_name    text,                   -- labels captured at feedback time, so notes stay
  menu_name    text,                   --   readable even if the item is later renamed/deleted
  client_name  text,
  note         text not null,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid references public.users(id) on delete set null
);
create index if not exists share_feedback_workspace_idx on public.share_feedback (workspace_id);
create index if not exists share_feedback_share_idx     on public.share_feedback (share_id);

-- What a note is about. Added after launch, so additive and re-runnable on a
-- database that already has notes. A note targets one kind of thing and one or
-- more ids of it (several = a bulk request); `general` has none. Labels and
-- `context` (e.g. the item's category and menu, or the items using a modifier)
-- are captured at submit time so a note stays readable after the menu changes.
-- item_id / item_name stay filled for single-item notes, as before.
alter table public.share_feedback
  add column if not exists target_kind   text,
  add column if not exists target_ids    bigint[] not null default '{}',
  add column if not exists target_labels text[]   not null default '{}',
  add column if not exists context       text,
  add column if not exists image_keys    text[]   not null default '{}',
  -- Preview screen the note came from; 'both' = a bulk request picked on both.
  -- Null on notes left before this was recorded.
  add column if not exists source        text;
update public.share_feedback
   set target_kind   = case when item_id is null then 'general' else 'item' end,
       target_ids    = case when item_id is null then '{}'::bigint[] else array[item_id] end,
       target_labels = case when item_id is null then '{}'::text[] else array[coalesce(item_name, '')] end
 where target_kind is null;
alter table public.share_feedback alter column target_kind set default 'general';
alter table public.share_feedback alter column target_kind set not null;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.share_feedback'::regclass
                    and conname = 'share_feedback_target_kind_check') then
    alter table public.share_feedback add constraint share_feedback_target_kind_check
      check (target_kind in ('item', 'category', 'modifier', 'option', 'general'));
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.share_feedback'::regclass
                    and conname = 'share_feedback_source_check') then
    alter table public.share_feedback add constraint share_feedback_source_check
      check (source in ('pos', 'kiosk', 'both'));
  end if;
end;
$$;

-- Images a client attached to notes. A row is written (by
-- add_share_feedback_image) before the API stores the file, with a key this
-- database generates under the share's own prefix, so: the client never picks
-- a key, each share has a hard image cap, and add_share_feedback accepts only
-- keys recorded here for the same share. Files live in S3 under
-- ops-menu-manager/feedback/<share id>/; deleting a share removes these rows,
-- not the files.
create table if not exists public.share_feedback_images (
  key        text primary key,
  share_id   uuid not null references public.workspace_shares(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists share_feedback_images_share_idx on public.share_feedback_images (share_id);

create or replace function public.app_require_user(p_caller uuid)
returns void
language plpgsql
stable
as $$
begin
  if p_caller is null or not exists (select 1 from public.users where id = p_caller) then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
end;
$$;

-- Team: mint a share from the workspace's CURRENT saved data. Copies `data`
-- server-side (not from the client) so the snapshot is exactly what's in the
-- database. Token = 32 random bytes as base64url, no padding. The returned row
-- omits the snapshot blob.
drop function if exists public.create_workspace_share(uuid, uuid);  -- replaced by the version below
create or replace function public.create_workspace_share(
  p_caller uuid, p_workspace uuid, p_show_optional boolean default false
)
returns table (
  id uuid, token text, workspace_id uuid, workspace_name text,
  created_at timestamptz, expires_at timestamptz, revoked_at timestamptz,
  show_optional_modifiers boolean
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
#variable_conflict use_column
begin
  perform public.app_require_user(p_caller);
  if not exists (select 1 from public.workspaces w where w.id = p_workspace) then
    raise exception 'Workspace not found' using errcode = 'P0002';
  end if;

  return query
    insert into public.workspace_shares (token, workspace_id, workspace_name, snapshot, schema_version, created_by, show_optional_modifiers)
    select
      -- base64 → base64url; translate() also drops any line breaks encode() adds.
      rtrim(translate(encode(gen_random_bytes(32), 'base64'), E'+/\n\r', '-_'), '='),
      w.id, w.name, w.data, w.schema_version, p_caller, coalesce(p_show_optional, false)
      from public.workspaces w
     where w.id = p_workspace
    returning workspace_shares.id, workspace_shares.token, workspace_shares.workspace_id,
              workspace_shares.workspace_name, workspace_shares.created_at,
              workspace_shares.expires_at, workspace_shares.revoked_at,
              workspace_shares.show_optional_modifiers;
end;
$$;

-- Team: a workspace's shares, newest first, without the snapshot blob.
drop function if exists public.list_workspace_shares(uuid, uuid);  -- its result columns changed
create or replace function public.list_workspace_shares(p_caller uuid, p_workspace uuid)
returns table (
  id uuid, token text, workspace_id uuid, workspace_name text,
  created_at timestamptz, expires_at timestamptz, revoked_at timestamptz,
  show_optional_modifiers boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  perform public.app_require_user(p_caller);
  return query
    select s.id, s.token, s.workspace_id, s.workspace_name, s.created_at, s.expires_at, s.revoked_at,
           s.show_optional_modifiers
      from public.workspace_shares s
     where s.workspace_id = p_workspace
     order by s.created_at desc;
end;
$$;

-- Team: revoke a share. Idempotent; keeps the original revoked_at.
create or replace function public.revoke_workspace_share(p_caller uuid, p_share uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.app_require_user(p_caller);
  update public.workspace_shares
     set revoked_at = now()
   where id = p_share
     and revoked_at is null;
end;
$$;

-- Client (no caller): fetch a snapshot by token. Zero rows for an unknown,
-- revoked or expired token — the caller can't tell which, so it learns nothing.
drop function if exists public.get_workspace_share(text);  -- its result columns changed
create or replace function public.get_workspace_share(p_token text)
returns table (
  workspace_name text, snapshot jsonb, schema_version int, expires_at timestamptz,
  show_optional_modifiers boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.workspace_name, s.snapshot, s.schema_version, s.expires_at, s.show_optional_modifiers
    from public.workspace_shares s
   where s.token = p_token
     and s.revoked_at is null
     and s.expires_at > now();
$$;

-- Client (no caller): leave a note against a valid share. Input is trimmed and
-- length-capped here, and each share accepts at most 500 notes, so an anonymous
-- holder of a link can't flood the table. The share row is locked while
-- counting so concurrent notes can't overshoot the cap.
--
-- Targets: p_target_kind / p_target_ids / p_target_labels (≤ 100 ids). When
-- p_target_kind is null the note is derived from p_item_id as before (item or
-- general), which keeps six-argument callers working. Images: up to 5 keys, each
-- one add_share_feedback_image recorded for this same share.
drop function if exists public.add_share_feedback(text, bigint, text, text, text, text);
drop function if exists public.add_share_feedback(text, bigint, text, text, text, text, text, bigint[], text[], text, text[]);
create or replace function public.add_share_feedback(
  p_token         text,
  p_item_id       bigint,
  p_item_name     text,
  p_menu_name     text,
  p_client_name   text,
  p_note          text,
  p_target_kind   text     default null,
  p_target_ids    bigint[] default null,
  p_target_labels text[]   default null,
  p_context       text     default null,
  p_image_keys    text[]   default null,
  p_source        text     default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_share     public.workspace_shares;
  v_note      text := btrim(p_note);
  v_client    text := nullif(left(btrim(p_client_name), 100), '');
  v_kind      text := coalesce(p_target_kind, case when p_item_id is null then 'general' else 'item' end);
  v_ids       bigint[] := coalesce(p_target_ids, case when p_item_id is null then '{}'::bigint[] else array[p_item_id] end);
  v_labels    text[] := coalesce(p_target_labels, case when p_item_id is null then '{}'::text[] else array[coalesce(p_item_name, '')] end);
  v_images    text[] := coalesce(p_image_keys, '{}');
  v_item_id   bigint;
  v_item_name text;
begin
  select * into v_share
    from public.workspace_shares
   where token = p_token
     and revoked_at is null
     and expires_at > now()
     for update;
  if not found then
    raise exception 'link expired or invalid' using errcode = 'P0002';
  end if;

  if v_note is null or v_note = '' then
    raise exception 'note is required' using errcode = '22023';
  end if;
  if length(v_note) > 2000 then
    raise exception 'note is too long (max 2000 characters)' using errcode = '22023';
  end if;

  if v_kind not in ('item', 'category', 'modifier', 'option', 'general') then
    raise exception 'unknown target kind' using errcode = '22023';
  end if;
  if p_source not in ('pos', 'kiosk', 'both') then
    raise exception 'unknown source' using errcode = '22023';
  end if;
  if array_position(v_ids, null) is not null or array_position(v_labels, null) is not null
     or array_position(v_images, null) is not null then
    raise exception 'targets and images cannot contain nulls' using errcode = '22023';
  end if;
  if v_kind = 'general' and cardinality(v_ids) > 0 then
    raise exception 'general feedback has no targets' using errcode = '22023';
  end if;
  if v_kind <> 'general' and cardinality(v_ids) = 0 then
    raise exception 'a target is required' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 100 or cardinality(v_labels) > 100 then
    raise exception 'too many targets (max 100)' using errcode = '22023';
  end if;
  v_labels := array(select left(l, 200) from unnest(v_labels) with ordinality u(l, n) order by n);
  v_images := array(select k from unnest(v_images) with ordinality u(k, n) group by k order by min(n));
  if cardinality(v_images) > 5 then
    raise exception 'too many images (max 5)' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_images) k
              where not exists (select 1 from public.share_feedback_images i
                                 where i.key = k and i.share_id = v_share.id)) then
    raise exception 'unknown image' using errcode = '22023';
  end if;

  if (select count(*) from public.share_feedback where share_id = v_share.id) >= 500 then
    raise exception 'feedback limit reached' using errcode = '22023';
  end if;

  if v_kind = 'item' and cardinality(v_ids) = 1 then
    v_item_id := v_ids[1];
    v_item_name := left(coalesce(p_item_name, v_labels[1]), 200);
  end if;

  insert into public.share_feedback (
    share_id, workspace_id, item_id, item_name, menu_name, client_name, note,
    target_kind, target_ids, target_labels, context, image_keys, source
  )
  values (
    v_share.id,
    v_share.workspace_id,
    v_item_id,
    v_item_name,
    left(p_menu_name, 200),
    v_client,
    v_note,
    v_kind,
    v_ids,
    v_labels,
    nullif(left(btrim(p_context), 1000), ''),
    v_images,
    p_source
  );
end;
$$;

-- Client (no caller): record a new feedback image for a valid share and return
-- the S3 key to store it under. The API calls this after checking the file's
-- bytes and before uploading, so an unknown/expired token never reaches S3.
-- The key is generated here — never by the client — and each share holds at
-- most 50 images (share row locked while counting).
create or replace function public.add_share_feedback_image(p_token text, p_ext text)
returns text
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_share_id uuid;
  v_key      text;
begin
  select id into v_share_id
    from public.workspace_shares
   where token = p_token
     and revoked_at is null
     and expires_at > now()
     for update;
  if not found then
    raise exception 'link expired or invalid' using errcode = 'P0002';
  end if;
  if p_ext is null or p_ext not in ('jpg', 'png', 'webp') then
    raise exception 'unsupported image type' using errcode = '22023';
  end if;
  if (select count(*) from public.share_feedback_images where share_id = v_share_id) >= 50 then
    raise exception 'image limit reached' using errcode = '22023';
  end if;

  v_key := 'ops-menu-manager/feedback/' || v_share_id || '/' || encode(gen_random_bytes(16), 'hex') || '.' || p_ext;
  insert into public.share_feedback_images (key, share_id) values (v_key, v_share_id);
  return v_key;
end;
$$;

-- API only, after the S3 upload failed: forget the image so it doesn't count
-- against the cap. Keys already attached to a note are kept.
create or replace function public.remove_share_feedback_image(p_token text, p_key text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.share_feedback_images i
   using public.workspace_shares s
   where i.key = p_key
     and i.share_id = s.id
     and s.token = p_token
     and not exists (select 1 from public.share_feedback f
                      where f.share_id = s.id and p_key = any (f.image_keys));
$$;

-- Team: a workspace's feedback across all its shares, newest first. Dropped
-- first because its result columns grew (create or replace can't change them).
drop function if exists public.list_share_feedback(uuid, uuid);
create or replace function public.list_share_feedback(p_caller uuid, p_workspace uuid)
returns table (
  id bigint, share_id uuid, workspace_id uuid, item_id bigint, item_name text, menu_name text,
  client_name text, note text, created_at timestamptz, resolved_at timestamptz,
  target_kind text, target_ids bigint[], target_labels text[], context text, image_keys text[],
  source text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  perform public.app_require_user(p_caller);
  return query
    select f.id, f.share_id, f.workspace_id, f.item_id, f.item_name, f.menu_name,
           f.client_name, f.note, f.created_at, f.resolved_at,
           f.target_kind, f.target_ids, f.target_labels, f.context, f.image_keys, f.source
      from public.share_feedback f
     where f.workspace_id = p_workspace
     order by f.created_at desc;
end;
$$;

-- Team: mark a note resolved (recording who) or reopen it.
create or replace function public.set_share_feedback_resolved(p_caller uuid, p_id bigint, p_resolved boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.app_require_user(p_caller);
  update public.share_feedback
     set resolved_at = case when p_resolved then now() end,
         resolved_by = case when p_resolved then p_caller end
   where id = p_id;
  if not found then
    raise exception 'Feedback not found' using errcode = 'P0002';
  end if;
end;
$$;

-- =============================================================================
-- API role
-- =============================================================================
-- menu_api is a NOLOGIN group role. Create the API's login user separately and
-- `grant menu_api to <login user>`. It can execute the functions above and
-- nothing else — no direct table access.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'menu_api') then
    create role menu_api nologin;
  end if;
end;
$$;

revoke all on all tables in schema public from public, menu_api;
revoke execute on all functions in schema public from public;
grant usage on schema public to menu_api;
grant execute on function
  public.sign_in(text, text),
  public.list_workspaces(),
  public.get_workspace(uuid),
  public.create_workspace(uuid, text, jsonb, int),
  public.rename_workspace(uuid, uuid, text),
  public.delete_workspace(uuid, uuid),
  public.save_workspace(uuid, uuid, bigint, jsonb, int),
  public.get_workspace_version(uuid),
  public.get_lock_state(uuid),
  public.claim_workspace_lock(uuid, uuid, interval),
  public.release_workspace_lock(uuid, uuid),
  public.heartbeat_workspace_lock(uuid, uuid),
  public.request_force_takeover(uuid, uuid),
  public.force_claim_workspace_lock(uuid, uuid),
  public.get_role(uuid),
  public.list_profiles(),
  public.set_user_role(uuid, uuid, text),
  public.remove_user(uuid, uuid),
  public.create_workspace_share(uuid, uuid, boolean),
  public.list_workspace_shares(uuid, uuid),
  public.revoke_workspace_share(uuid, uuid),
  public.get_workspace_share(text),
  public.add_share_feedback(text, bigint, text, text, text, text, text, bigint[], text[], text, text[], text),
  public.add_share_feedback_image(text, text),
  public.remove_share_feedback_image(text, text),
  public.list_share_feedback(uuid, uuid),
  public.set_share_feedback_resolved(uuid, bigint, boolean)
to menu_api;
