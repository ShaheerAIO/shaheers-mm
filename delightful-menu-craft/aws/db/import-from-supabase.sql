-- =============================================================================
-- Load a Supabase export into the AWS schema
-- =============================================================================
-- Run by import-to-aws.sh after schema.sql, once the CSVs written by
-- export-from-supabase.sh have been \copy'd into the supabase_export.* staging
-- tables. Expects the target tables to be empty.
--
-- User ids are carried over unchanged, so workspaces.created_by/updated_by and
-- audit_log.user_id keep pointing at the right person. The one exception is an
-- email that has more than one auth.users row (an SSO sign-in that created a
-- fresh user instead of linking): those collapse onto a single user, preferring
-- an admin, then the most recent sign-in, and every reference is rewritten to it.
--
-- Users without an email are dropped (they can't sign in through Entra anyway);
-- references to them become null, as `on delete set null` would.
--
-- Locks are cleared: nobody holds a session on the new stack at cutover.
-- =============================================================================

begin;

create temp table user_map on commit drop as
with ranked as (
  select u.id,
         lower(trim(u.email)) as email,
         u.created_at,
         row_number() over (
           partition by lower(trim(u.email))
           order by (p.role = 'admin') desc nulls last,
                    u.last_sign_in_at desc nulls last,
                    u.created_at asc
         ) as rn
    from supabase_export.auth_users u
    left join supabase_export.profiles p on p.id = u.id
   where coalesce(trim(u.email), '') <> ''
)
select r.id as old_id, c.id as new_id, c.email, c.created_at, (r.rn = 1) as is_canonical
  from ranked r
  join ranked c on c.email = r.email and c.rn = 1;

insert into public.users (id, email, created_at)
select new_id, email, created_at from user_map where is_canonical;

-- A duplicate that was an admin makes the surviving user an admin.
insert into public.profiles (id, email, role, created_at)
select m.new_id,
       m.email,
       case when bool_or(p.role = 'admin') then 'admin' else 'member' end,
       min(coalesce(p.created_at, m.created_at))
  from user_map m
  left join supabase_export.profiles p on p.id = m.old_id
 group by m.new_id, m.email;

alter table public.workspaces disable trigger user;

insert into public.workspaces (
  id, name, data, schema_version, version, created_by, updated_by, created_at, updated_at
)
select w.id, w.name, w.data, w.schema_version, w.version,
       cb.new_id, ub.new_id, w.created_at, w.updated_at
  from supabase_export.workspaces w
  left join user_map cb on cb.old_id = w.created_by
  left join user_map ub on ub.old_id = w.updated_by;

alter table public.workspaces enable trigger user;

-- History keeps the original ids of users who no longer exist; only merged
-- duplicates are rewritten.
insert into public.audit_log (
  id, workspace_id, workspace_name, action, version, user_id, user_email, created_at
)
overriding system value
select a.id, a.workspace_id, a.workspace_name, a.action, a.version,
       coalesce(m.new_id, a.user_id), a.user_email, a.created_at
  from supabase_export.audit_log a
  left join user_map m on m.old_id = a.user_id;

select setval(
  pg_get_serial_sequence('public.audit_log', 'id'),
  coalesce((select max(id) from public.audit_log), 0) + 1,
  false
);

-- Client preview links keep their tokens, ids and timestamps, so links already
-- sent to clients keep working (until their original expiry) after cutover.
insert into public.workspace_shares (
  id, token, workspace_id, workspace_name, snapshot, schema_version,
  created_by, created_at, expires_at, revoked_at, show_optional_modifiers
)
select s.id, s.token, s.workspace_id, s.workspace_name, s.snapshot, s.schema_version,
       cb.new_id, s.created_at, s.expires_at, s.revoked_at,
       coalesce(s.show_optional_modifiers, false)
  from supabase_export.workspace_shares s
  left join user_map cb on cb.old_id = s.created_by;

-- Feedback images: Supabase Storage keeps them at <share id>/<random>.<ext> in
-- bucket share-feedback; here they live in S3 under ops-menu-manager/feedback/
-- with the same relative path, so keys only gain the prefix. The files
-- themselves are copied separately (aws/README.md, cutover runbook).
insert into public.share_feedback_images (key, share_id, created_at)
select 'ops-menu-manager/feedback/' || i.key, i.share_id, i.created_at
  from supabase_export.share_feedback_images i;

insert into public.share_feedback (
  id, share_id, workspace_id, item_id, item_name, menu_name, client_name, note,
  created_at, resolved_at, resolved_by,
  target_kind, target_ids, target_labels, context, image_keys, source
)
overriding system value
select f.id, f.share_id, f.workspace_id, f.item_id, f.item_name, f.menu_name, f.client_name, f.note,
       f.created_at, f.resolved_at, rb.new_id,
       coalesce(f.target_kind, case when f.item_id is null then 'general' else 'item' end),
       coalesce(f.target_ids, case when f.item_id is null then '{}'::bigint[] else array[f.item_id] end),
       coalesce(f.target_labels, case when f.item_id is null then '{}'::text[] else array[coalesce(f.item_name, '')] end),
       f.context,
       array(select 'ops-menu-manager/feedback/' || k
               from unnest(coalesce(f.image_keys, '{}'::text[])) with ordinality u(k, n) order by n),
       f.source
  from supabase_export.share_feedback f
  left join user_map rb on rb.old_id = f.resolved_by;

select setval(
  pg_get_serial_sequence('public.share_feedback', 'id'),
  coalesce((select max(id) from public.share_feedback), 0) + 1,
  false
);

commit;
