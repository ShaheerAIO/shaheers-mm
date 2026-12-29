#!/usr/bin/env bash
# Export everything the AWS schema needs from the Supabase database to CSV.
#
#   SUPABASE_DB_URL='postgresql://postgres.<ref>:<password>@<pooler-host>:5432/postgres' \
#     ./export-from-supabase.sh [out-dir]
#
# Use the session-mode connection string from Supabase → Project Settings →
# Database. Read-only: nothing in Supabase is modified. Needs psql
# (`brew install libpq` and add it to PATH).
set -euo pipefail

: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL to the Supabase Postgres connection string}"
OUT="${1:-./supabase-export}"
mkdir -p "$OUT"

psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -q <<SQL
\copy (select id, email, created_at, last_sign_in_at from auth.users order by created_at) to '$OUT/auth_users.csv' with (format csv, header)
\copy (select id, email, role, created_at from public.profiles order by created_at) to '$OUT/profiles.csv' with (format csv, header)
\copy (select id, name, data, schema_version, version, created_by, updated_by, created_at, updated_at from public.workspaces order by created_at) to '$OUT/workspaces.csv' with (format csv, header)
\copy (select id, workspace_id, workspace_name, action, version, user_id, user_email, created_at from public.audit_log order by id) to '$OUT/audit_log.csv' with (format csv, header)
\copy (select id, token, workspace_id, workspace_name, snapshot, schema_version, created_by, created_at, expires_at, revoked_at, show_optional_modifiers from public.workspace_shares order by created_at) to '$OUT/workspace_shares.csv' with (format csv, header)
\copy (select id, share_id, workspace_id, item_id, item_name, menu_name, client_name, note, created_at, resolved_at, resolved_by, target_kind, target_ids, target_labels, context, image_keys, source from public.share_feedback order by id) to '$OUT/share_feedback.csv' with (format csv, header)
\copy (select key, share_id, created_at from public.share_feedback_images order by created_at) to '$OUT/share_feedback_images.csv' with (format csv, header)
SQL

for f in auth_users profiles workspaces audit_log workspace_shares share_feedback share_feedback_images; do
  printf '%-16s %s rows\n' "$f" "$(($(wc -l < "$OUT/$f.csv") - 1))"
done
echo "Wrote $OUT. It contains every menu, user email and live share token — keep it out of git."
echo "Feedback image FILES are not exported: copy Supabase Storage bucket share-feedback to"
echo "s3://aio-assets-internal/ops-menu-manager/feedback/ (same relative paths) — see aws/README.md."
