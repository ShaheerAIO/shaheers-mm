#!/usr/bin/env bash
# Create the schema on the AWS database and load a Supabase export into it.
#
#   AWS_DB_URL='postgresql://<owner>:<password>@<rds-endpoint>:5432/<db>?sslmode=require' \
#     ./import-to-aws.sh [export-dir]
#
# Connect as the database owner (not the API's menu_api login): it creates
# tables and functions, and temporarily disables the audit trigger so imported
# workspaces don't log fresh "create" rows. Run against an empty database; the
# import aborts and rolls back if the tables already hold data.
set -euo pipefail

: "${AWS_DB_URL:?Set AWS_DB_URL to the target Postgres connection string}"
IN="${1:-./supabase-export}"
HERE="$(cd "$(dirname "$0")" && pwd)"

for f in auth_users profiles workspaces audit_log workspace_shares share_feedback share_feedback_images; do
  [[ -f "$IN/$f.csv" ]] || { echo "Missing $IN/$f.csv — run export-from-supabase.sh first." >&2; exit 1; }
done

psql "$AWS_DB_URL" -v ON_ERROR_STOP=1 -q -f "$HERE/schema.sql"

psql "$AWS_DB_URL" -v ON_ERROR_STOP=1 -q <<SQL
do \$\$
begin
  if exists (select 1 from public.users) or exists (select 1 from public.workspaces) then
    raise exception 'Target database already has users or workspaces; refusing to import.';
  end if;
end;
\$\$;
\i '$HERE/staging.sql'
\copy supabase_export.auth_users from '$IN/auth_users.csv' with (format csv, header)
\copy supabase_export.profiles from '$IN/profiles.csv' with (format csv, header)
\copy supabase_export.workspaces from '$IN/workspaces.csv' with (format csv, header)
\copy supabase_export.audit_log from '$IN/audit_log.csv' with (format csv, header)
\copy supabase_export.workspace_shares from '$IN/workspace_shares.csv' with (format csv, header)
\copy supabase_export.share_feedback from '$IN/share_feedback.csv' with (format csv, header)
\copy supabase_export.share_feedback_images from '$IN/share_feedback_images.csv' with (format csv, header)
\i '$HERE/import-from-supabase.sql'
drop schema supabase_export cascade;
SQL

psql "$AWS_DB_URL" -q -c "
  select 'users' as table, count(*) from public.users
  union all select 'admins', count(*) from public.profiles where role = 'admin'
  union all select 'workspaces', count(*) from public.workspaces
  union all select 'audit_log', count(*) from public.audit_log
  union all select 'workspace_shares', count(*) from public.workspace_shares
  union all select 'share_feedback', count(*) from public.share_feedback
  union all select 'share_feedback_images', count(*) from public.share_feedback_images;"
