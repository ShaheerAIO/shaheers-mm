-- =============================================================================
-- Delightful Menu Craft — backend schema (Supabase / Postgres)
-- =============================================================================
-- Apply this in the Supabase SQL editor (Dashboard → SQL → New query) or via
-- `supabase db push`. Safe to re-run: guarded with `if not exists` / `or replace`.
--
-- Security model: access is enforced by RLS server-side. The frontend ships
-- only the public `anon` key; every request carries the logged-in user's JWT.
-- "Flat" permissions: any authenticated user may read/write workspaces.
-- Auth is Microsoft 365 (Entra ID) SSO only — no passwords. Public sign-up is
-- ON so first-time Microsoft users are provisioned automatically; a
-- before-user-created auth hook (`restrict_signup_to_aio` below) rejects
-- every email outside the `aioapp.com` tenant, which is what actually keeps
-- registration closed.
-- =============================================================================

-- One JSON document per menu build ------------------------------------------
create table if not exists public.workspaces (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  data           jsonb not null default '{}'::jsonb,   -- serialized store data slice
  schema_version int  not null default 15,             -- mirrors the store persist version
  version        bigint not null default 1,            -- optimistic-concurrency counter
  created_by     uuid references auth.users(id),
  updated_by     uuid references auth.users(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Let a user be deleted without blocking on workspaces they touched: null the
-- reference instead of erroring. (Inline FKs default to NO ACTION, which would
-- make `auth.admin.deleteUser` fail for anyone who created/updated a workspace.)
-- Idempotent: drop-then-recreate so re-running the schema applies the rule.
alter table public.workspaces drop constraint if exists workspaces_created_by_fkey;
alter table public.workspaces add constraint workspaces_created_by_fkey
  foreign key (created_by) references auth.users(id) on delete set null;
alter table public.workspaces drop constraint if exists workspaces_updated_by_fkey;
alter table public.workspaces add constraint workspaces_updated_by_fkey
  foreign key (updated_by) references auth.users(id) on delete set null;

-- Single-editor lock ---------------------------------------------------------
-- The first person to open a workspace becomes the sole editor; everyone else
-- opens read-only. The lock is advisory (enforced client-side by an atomic
-- conditional UPDATE) and auto-expires after 30 min of inactivity. The
-- force_takeover_* columns carry an admin override signal: when set, the
-- current editor's tab flushes its pending save and releases the lock.
alter table public.workspaces
  add column if not exists locked_by         uuid references auth.users(id) on delete set null,
  add column if not exists locked_by_email   text,
  add column if not exists locked_at         timestamptz,
  add column if not exists force_takeover_by uuid references auth.users(id) on delete set null,
  add column if not exists force_takeover_at timestamptz;

-- Immutable audit trail (who did what, when) --------------------------------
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
-- Audit trigger — runs server-side, so the client cannot skip or forge it.
-- Captures auth.uid() and the user's email from auth.users.
-- =============================================================================
create or replace function public.log_workspace_audit()
returns trigger
language plpgsql
security definer            -- needs to read auth.users for the email
set search_path = public
as $$
declare
  v_email text;
  v_uid   uuid := auth.uid();
begin
  select email into v_email from auth.users where id = v_uid;

  if (tg_op = 'DELETE') then
    insert into public.audit_log (workspace_id, workspace_name, action, version, user_id, user_email)
    values (old.id, old.name, 'delete', old.version, v_uid, v_email);
    return old;
  elsif (tg_op = 'UPDATE') then
    insert into public.audit_log (workspace_id, workspace_name, action, version, user_id, user_email)
    values (new.id, new.name, 'update', new.version, v_uid, v_email);
    return new;
  else -- INSERT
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

-- Keep updated_at fresh on every write --------------------------------------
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
-- Row-Level Security
-- =============================================================================
alter table public.workspaces enable row level security;
alter table public.audit_log  enable row level security;

-- Workspaces: any authenticated user has full access (flat model).
drop policy if exists workspaces_all on public.workspaces;
create policy workspaces_all on public.workspaces
  for all
  to authenticated
  using (true)
  with check (true);

-- Audit log: authenticated users may read and insert, but never update/delete
-- (tamper-resistant). Inserts come from the trigger; this also allows the
-- trigger's row to satisfy RLS when invoked in the user's context.
drop policy if exists audit_select on public.audit_log;
create policy audit_select on public.audit_log
  for select
  to authenticated
  using (true);

drop policy if exists audit_insert on public.audit_log;
create policy audit_insert on public.audit_log
  for insert
  to authenticated
  with check (true);

-- =============================================================================
-- Roles & user management (admin / member)
-- =============================================================================
-- "member" can read/write menus (the flat model above). "admin" can also
-- manage users via the `set-role` / `remove-user` Edge Functions. Roles live here, NOT in
-- client state, and clients cannot write this table (see policies) — only the
-- security-definer trigger and the service-role function can. That's the
-- privilege-escalation guard.

create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  role       text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);

-- Auto-create a profile row when a user is added (invite or dashboard).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill profiles for any users created before this table existed.
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do nothing;

alter table public.profiles enable row level security;

-- Anyone logged in can READ profiles (to know their own role + list the team).
-- No write policies exist for normal roles → members cannot change roles from
-- the client. Writes happen only via the trigger (security definer) and the
-- service-role Edge Function (which bypasses RLS).
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select
  to authenticated
  using (true);

-- =============================================================================
-- Auth hook: restrict sign-up to the AIO tenant
-- =============================================================================
-- Public sign-up is ON so first-time Microsoft SSO users are provisioned
-- automatically. THIS HOOK is what keeps that from being open to the world:
-- Supabase Auth calls it immediately before inserting into auth.users and
-- aborts when it returns an error object. Wire it up once in
--   Dashboard → Authentication → Hooks → "Before User Created".
create or replace function public.restrict_signup_to_aio(event jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_email text := lower(event -> 'user' ->> 'email');
begin
  if v_email is null or split_part(v_email, '@', 2) <> 'aioapp.com' then
    return jsonb_build_object(
      'error', jsonb_build_object(
        'http_code', 403,
        'message', 'Only aioapp.com accounts can use Menu Manager.'
      )
    );
  end if;
  return '{}'::jsonb;    -- allow
end;
$$;

-- Supabase Auth runs the hook as `supabase_auth_admin`; nobody else may call it.
grant execute on function public.restrict_signup_to_aio(jsonb) to supabase_auth_admin;
revoke execute on function public.restrict_signup_to_aio(jsonb) from authenticated, anon, public;

-- =============================================================================
-- Admin force-takeover of the single-editor lock
-- =============================================================================
-- Members can only take over a lock that is free or stale (handled client-side).
-- Admins can force a takeover of a live lock: this RPC sets the signal that the
-- current editor's tab watches for, prompting it to flush its edits and release.
-- security definer + an explicit role check keeps the override non-forgeable by
-- non-admins, even though the flat workspaces policy would otherwise allow the
-- write. Runs as the caller-checked admin, not the service role.
create or replace function public.request_force_takeover(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select role from public.profiles where id = auth.uid()) <> 'admin' then
    raise exception 'not authorized';
  end if;
  update public.workspaces
     set force_takeover_by = auth.uid(), force_takeover_at = now()
   where id = p_workspace;
end;
$$;

-- =============================================================================
-- Client preview links (frozen workspace snapshots + client feedback)
-- =============================================================================
-- A signed-in team member mints a link to a FROZEN COPY of a workspace. The
-- client who opens it is NOT signed in (`anon` role) and can only:
--   * read that one snapshot, by presenting its unguessable token, and
--   * leave feedback notes against it.
-- `anon` has no table policies and no table privileges at all: both actions go
-- through the security-definer RPCs below, which check the token, revocation
-- and the 10-day expiry server-side. Knowing a token gets you exactly one
-- snapshot; there is no way to enumerate shares or read live workspace data.
-- Revoking/resolving is done by the team (`authenticated`, flat model).
--
-- None of this writes to `workspaces`, so the workspace audit trigger and the
-- optimistic-concurrency version are untouched by sharing.

-- gen_random_bytes() for tokens. Supabase installs pgcrypto in the `extensions`
-- schema; the security-definer functions below pin search_path = public, so
-- they call it schema-qualified as extensions.gen_random_bytes().
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.workspace_shares (
  id             uuid primary key default gen_random_uuid(),
  token          text not null unique,                 -- 256-bit random, base64url
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  workspace_name text not null,                        -- name at snapshot time
  snapshot       jsonb not null,                       -- copy of workspaces.data, frozen
  schema_version int  not null,                        -- store version the snapshot was written with
  created_by     uuid references auth.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '10 days',
  revoked_at     timestamptz
);

create index if not exists workspace_shares_workspace_idx on public.workspace_shares (workspace_id);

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
  resolved_by  uuid references auth.users(id) on delete set null
);

create index if not exists share_feedback_workspace_idx on public.share_feedback (workspace_id);
create index if not exists share_feedback_share_idx     on public.share_feedback (share_id);

alter table public.workspace_shares enable row level security;
alter table public.share_feedback   enable row level security;

-- Team: read and update (revoke = set revoked_at; resolve = set resolved_*).
-- No insert/delete policies: rows are created only by the RPCs below and are
-- removed only by cascade when their workspace is deleted.
drop policy if exists workspace_shares_select on public.workspace_shares;
create policy workspace_shares_select on public.workspace_shares
  for select
  to authenticated
  using (true);

drop policy if exists workspace_shares_update on public.workspace_shares;
create policy workspace_shares_update on public.workspace_shares
  for update
  to authenticated
  using (true)
  with check (true);

drop policy if exists share_feedback_select on public.share_feedback;
create policy share_feedback_select on public.share_feedback
  for select
  to authenticated
  using (true);

drop policy if exists share_feedback_update on public.share_feedback;
create policy share_feedback_update on public.share_feedback
  for update
  to authenticated
  using (true)
  with check (true);

-- Clients: nothing. RLS with no anon policy already denies every row; revoking
-- the table privileges Supabase grants `anon` by default is defense in depth,
-- so a future mistaken `to public` policy still can't expose snapshots.
revoke all on table public.workspace_shares from anon;
revoke all on table public.share_feedback   from anon;

-- Team: mint a share from the workspace's CURRENT saved data -----------------
-- Copies `data` server-side (not from the client) so the snapshot is exactly
-- what's in the database. Token = 32 random bytes as base64url, no padding.
create or replace function public.create_workspace_share(p_workspace uuid)
returns public.workspace_shares
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws    record;
  v_share public.workspace_shares;
begin
  if auth.uid() is null then
    raise exception 'not authorized';
  end if;

  select name, data, schema_version into v_ws
    from public.workspaces
   where id = p_workspace;
  if not found then
    raise exception 'workspace not found';
  end if;

  insert into public.workspace_shares (token, workspace_id, workspace_name, snapshot, schema_version, created_by)
  values (
    -- base64 → base64url; translate() also drops any line breaks encode() adds.
    rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), E'+/\n\r', '-_'), '='),
    p_workspace,
    v_ws.name,
    v_ws.data,
    v_ws.schema_version,
    auth.uid()
  )
  returning * into v_share;

  return v_share;
end;
$$;

-- Team: revoke a share. Idempotent; keeps the original revoked_at.
create or replace function public.revoke_workspace_share(p_share uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not authorized';
  end if;
  update public.workspace_shares
     set revoked_at = now()
   where id = p_share
     and revoked_at is null;
end;
$$;

-- Client: fetch a snapshot by token. Zero rows for an unknown, revoked or
-- expired token — the caller can't tell which, so it learns nothing.
-- (language sql: avoids plpgsql OUT-column/table-column name ambiguity.)
create or replace function public.get_workspace_share(p_token text)
returns table (workspace_name text, snapshot jsonb, schema_version int, expires_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select s.workspace_name, s.snapshot, s.schema_version, s.expires_at
    from public.workspace_shares s
   where s.token = p_token
     and s.revoked_at is null
     and s.expires_at > now();
$$;

-- Client: leave a note against a valid share. Input is trimmed and length-
-- capped here, and each share accepts at most 500 notes, so an anonymous
-- holder of a link can't flood the table.
create or replace function public.add_share_feedback(
  p_token       text,
  p_item_id     bigint,
  p_item_name   text,
  p_menu_name   text,
  p_client_name text,
  p_note        text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_share  public.workspace_shares;
  v_note   text := btrim(p_note);
  v_client text := nullif(left(btrim(p_client_name), 100), '');
begin
  select * into v_share
    from public.workspace_shares
   where token = p_token
     and revoked_at is null
     and expires_at > now();
  if not found then
    raise exception 'link expired or invalid';
  end if;

  if v_note is null or v_note = '' then
    raise exception 'note is required';
  end if;
  if length(v_note) > 2000 then
    raise exception 'note is too long (max 2000 characters)';
  end if;

  if (select count(*) from public.share_feedback where share_id = v_share.id) >= 500 then
    raise exception 'feedback limit reached';
  end if;

  insert into public.share_feedback (share_id, workspace_id, item_id, item_name, menu_name, client_name, note)
  values (
    v_share.id,
    v_share.workspace_id,
    p_item_id,
    left(p_item_name, 200),
    left(p_menu_name, 200),
    v_client,
    v_note
  );
end;
$$;

-- Function privileges: Postgres grants EXECUTE to PUBLIC by default and
-- Supabase also grants it to anon/authenticated, so strip everything and grant
-- back explicitly. Only the two token-gated RPCs are reachable by `anon`.
revoke execute on function public.create_workspace_share(uuid) from public, anon, authenticated;
revoke execute on function public.revoke_workspace_share(uuid) from public, anon, authenticated;
revoke execute on function public.get_workspace_share(text)    from public, anon, authenticated;
revoke execute on function public.add_share_feedback(text, bigint, text, text, text, text) from public, anon, authenticated;

grant execute on function public.create_workspace_share(uuid) to authenticated;
grant execute on function public.revoke_workspace_share(uuid) to authenticated;
grant execute on function public.get_workspace_share(text)    to anon, authenticated;
grant execute on function public.add_share_feedback(text, bigint, text, text, text, text) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- BREAK-GLASS: promote the first/only admin. Idempotent and safe to re-run —
-- if Microsoft sign-in ever creates a fresh auth.users row instead of linking to
-- the existing one, this is how you get your admin role back. Edit the email to
-- match whatever address Entra actually returns.
-- -----------------------------------------------------------------------------
update public.profiles set role = 'admin'
where lower(email) = 'shaheer.hasnain@aioapp.com';
