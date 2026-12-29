# Moving off Supabase and Vercel to AWS

The app keeps running on Supabase + Vercel until cutover. This folder holds the
AWS side, built so the parts that need AWS credentials are as small as possible.

## Ready now

- **`db/schema.sql`** — the Postgres schema for RDS/Aurora. Every rule that used
  to live in Supabase (RLS, `auth.uid()`, the sign-up hook, the `set-role` /
  `remove-user` functions, the lock and save conditions in the client) is a SQL
  function that takes the caller's user id explicitly. The API's login role
  (`menu_api`) can execute those functions and has no table access.
- **`db/export-from-supabase.sh` → `db/import-to-aws.sh`** — moves users, roles,
  workspaces, audit history, client preview links and their feedback. User ids
  are kept, so nothing is remapped. Share tokens are kept too, so links already
  sent to clients keep working until they expire.
- **`db/test/`** — runs the schema and the import against an in-process
  Postgres and exercises every function: `cd aws/db && npm install && npm test`.
- **`src/lib/backend/`** — the app's only route to a server. `types.ts` is the
  contract; `supabaseBackend.ts` implements it today.

Deliberate behaviour changes in the new schema: lock-only updates are no longer
written to `audit_log` (heartbeats logged a row every 8s per open editor), lock
staleness is judged by the database clock instead of the browser's, and the
unconditional force-claim is admin-only (any signed-in user could make that
write under Supabase's flat RLS). Saves are refused unless the caller holds the
edit lock, so an editor who lost the lock while offline can't overwrite the new
editor's work when they reconnect; the Supabase backend applies the same rule
client-side today.

The lock's client-side behaviour is covered by `src/lib/__tests__/editLock.test.ts`
(`npm test` in the app), which runs real browser-tab simulations against this
schema in an in-process Postgres. One known gap remains and is marked as an
expected failure there: the lock is per user, not per tab, so the same person
can edit one project from two tabs at once.

## What the API has to do

Per request: verify the identity provider's token, call
`sign_in(subject, email)` to get the caller's user id (cache it by subject),
then call one function. Map SQLSTATE `42501` → 403, `22023` → 400, `P0002` → 404.

| `Backend` method | SQL function |
|---|---|
| `getMyRole` | `sign_in` (returns the role) |
| `listWorkspaces` | `list_workspaces()` |
| `getWorkspace` | `get_workspace(id)` |
| `createWorkspace` | `create_workspace(caller, name, data, schema_version)` |
| `renameWorkspace` | `rename_workspace(caller, id, name)` |
| `deleteWorkspace` | `delete_workspace(caller, id)` |
| `saveWorkspace` | `save_workspace(caller, id, expected_version, data, schema_version)` — returns `(outcome, version)`; outcome is `saved`, `conflict` (version moved) or `not_editor` (caller doesn't hold the lock) |
| `getWorkspaceVersion` | `get_workspace_version(id)` |
| `getLockState` | `get_lock_state(id)` |
| `claimLock` | `claim_workspace_lock(caller, id, stale_after)` |
| `releaseLock` | `release_workspace_lock(caller, id)` |
| `heartbeatLock` | `heartbeat_workspace_lock(caller, id)` |
| `requestForceTakeover` | `request_force_takeover(caller, id)` |
| `forceClaimLock` | `force_claim_workspace_lock(caller, id)` |
| `listProfiles` | `list_profiles()` |
| `setUserRole` | `set_user_role(caller, user, role)` |
| `removeUser` | `remove_user(caller, user)` |
| `createShare` | `create_workspace_share(caller, workspace, show_optional)` |
| `listShares` | `list_workspace_shares(caller, workspace)` |
| `revokeShare` | `revoke_workspace_share(caller, share)` |
| `getSharedSnapshot` | `get_workspace_share(token)` — **no sign-in**; zero rows for an unknown, revoked or expired token |
| `addShareFeedback` | `add_share_feedback(token, item_id, item_name, menu_name, client_name, note, target_kind, target_ids, target_labels, context, image_keys)` — **no sign-in**; the last five are optional |
| `uploadShareFeedbackImage` | `add_share_feedback_image(token, ext)` → key, then the server's own S3 PUT; `remove_share_feedback_image(token, key)` if that PUT fails — **no sign-in** |
| `listShareFeedback` | `list_share_feedback(caller, workspace)`; the API adds `image_urls` from `ASSET_PUBLIC_BASE_URL` |
| `setShareFeedbackResolved` | `set_share_feedback_resolved(caller, id, resolved)` |
| `getSignedUploadUrl` | none — port `supabase/functions/get-signed-upload-url` |

Client preview links are opened by restaurant owners who never sign in. The API
must serve `getSharedSnapshot`, `addShareFeedback` and `uploadShareFeedbackImage`
without an identity token and must not call `sign_in` for them; the share token
in the request is the only credential.

Feedback images (`POST /api/share/:token/images`, raw body, 10 per minute per IP)
pass through the server rather than a presigned URL, so the bytes can be
checked: at most 5 MB, and JPEG/PNG/WebP by magic bytes (the declared
Content-Type is ignored). The key, `ops-menu-manager/feedback/<share id>/<32 hex>.<ext>`,
is generated by `add_share_feedback_image`, which also refuses an invalid token
and a share's 51st image before anything reaches S3. `add_share_feedback`
accepts only keys recorded that way for the same share.
Every other share function rejects a null or unknown caller (`42501`). The
`/share/:token` route must load without a session, like `/login`.

The upload signer ports almost unchanged: replace its Supabase token check with
the API's, and drop the access-key secrets in favour of the function's IAM role
(`s3:PutObject` on the bucket).

Workspace payloads are whole menus; keep the API's body limit comfortably above
the largest `data` blob in the export.

`pagehide` releases the lock with a plain request that the browser may cut off;
the 90s staleness window already covers that. If the AWS backend uses `fetch`,
pass `keepalive: true` for `releaseLock`.

## Server

`server/` is that API, and it also serves the built SPA: one Express process
per container (Node 22, `Dockerfile.aws`), deployed as ECS service
`aio-ops-menu-manager` behind `aio-internal-alb` at
`ops-menu-manager.internal.dev.aioapp.com` (ECR repo `aio-ops-menu-manager`,
log group `/ecs/aio-ops-menu-manager`, RDS `aio-ops-menu-manager-db`, secrets
under `aio-ops-menu-manager/*`). Routes are in `server/app.js`, one SQL
function each.

| Variable | |
|---|---|
| `DATABASE_URL`, or `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` | a login granted `menu_api` — never the owner |
| `DB_SSL_CA` | CA bundle for TLS to RDS; the image sets `/app/rds-ca.pem`. Set it empty for a local non-TLS Postgres |
| `PORT` | default `8080` |
| `APP_ENV` | `production` \| `preview` \| `local`, passed to the browser via `/api/config` |
| `AUTH_MODE` | `cognito` (default) \| `dev` (unsigned `dev:<base64url {"email"}>` tokens; refused when `NODE_ENV=production`) \| `off` (everyone 401) |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_IDP_NAME` | required in `cognito` mode. Only ID tokens whose `identities[].providerName` is `COGNITO_IDP_NAME` (Entra) are accepted; there is no break-glass account |
| `COGNITO_DOMAIN` | hosted-UI domain without `https://`, for the browser |
| `S3_BUCKET`, `AWS_REGION` | image uploads (`aio-assets-internal`, `us-west-2`). Keys always start `ops-menu-manager/menu/` (team) or `ops-menu-manager/feedback/` (client feedback) |
| `ASSET_PUBLIC_BASE_URL` | where uploaded images are read from: the CloudFront distribution in front of the private bucket, `https://aio-assets.internal.dev.aioapp.com` |
| `DIST_DIR` | built SPA, default `../dist` relative to `server/` |

With `NODE_ENV=production` (the image sets it) the server refuses to start
without `S3_BUCKET` and `ASSET_PUBLIC_BASE_URL`. Otherwise, without `S3_BUCKET`,
`AWS_REGION` and `ASSET_PUBLIC_BASE_URL` it still starts and logs that uploads
are disabled; signing then returns a 500 envelope. S3 credentials come from the task role (`s3:PutObject` on
`aio-assets-internal/ops-menu-manager/*`) through the SDK's default chain.

Run locally against a Postgres that has `db/schema.sql` applied:

```bash
cd delightful-menu-craft && VITE_BACKEND=aws npm run build
cd server && npm install
AUTH_MODE=dev DATABASE_URL=postgres://api_login:…@127.0.0.1:5432/menu npm start
```

Tests run against a throwaway Postgres 16. The suite creates its own database
and a login that holds only `menu_api`, and drops the database at the end:

```bash
docker run -d --rm --name mm-test-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5434:5432 postgres:16
cd delightful-menu-craft/server
TEST_DATABASE_URL=postgres://postgres:dev@127.0.0.1:5434/postgres npm test
docker stop mm-test-pg
```

Without `TEST_DATABASE_URL` only the auth unit tests run.

Image: `docker build -f Dockerfile.aws --platform linux/amd64 -t aio-ops-menu-manager .`
from `delightful-menu-craft/` (builds the SPA with `VITE_BACKEND=aws` itself).

### Schema and API login: `server/scripts/migrate.js`

Connects as the database **owner** (`PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`
or `DATABASE_URL`, plus `DB_SSL_CA`), and in one transaction applies
`db/schema.sql`, creates the login `API_DB_USER` with password
`API_DB_PASSWORD` (or resets the password if it exists), and grants it
`menu_api` and `CONNECT` on the database. Idempotent; prints counts only.
It does not copy any data (that is the cutover runbook below).

The database is private to the VPC, so on AWS it runs as a one-off ECS task
with the app image: task definition family `aio-ops-menu-manager-migrate`,
command `node server/scripts/migrate.js`, `PGUSER=menu_owner`, and secrets
`PGPASSWORD` ← `aio-ops-menu-manager/db:password`, `API_DB_USER` /
`API_DB_PASSWORD` ← `aio-ops-menu-manager/api:username` / `:password`. Re-run
it (with the new image tag) after any change to `schema.sql`:

```bash
aws ecs run-task --cluster aio-internal --launch-type FARGATE \
  --task-definition aio-ops-menu-manager-migrate \
  --network-configuration 'awsvpcConfiguration={subnets=[subnet-0531f337446d93c84,subnet-05a93604209a608ee,subnet-004516cb4f607fc27],securityGroups=[sg-08f73ab6f391b4884],assignPublicIp=DISABLED}'
```

Logs go to `/ecs/aio-ops-menu-manager`, stream prefix `migrate`.

## Still open (needs AWS access or a decision)

1. **API runtime** — API Gateway + Lambda + RDS Proxy, or one small service on
   App Runner / ECS Fargate.
2. **Auth** — Cognito federated with Entra ID, or MSAL in the browser with the
   API validating Entra tokens directly. Either way, implement
   `Backend.auth` and pass the token subject to `sign_in`.
3. **Hosting** — S3 + CloudFront or Amplify Hosting. Serve `index.html` for
   403/404 so deep links (`/workspaces`, `/team`) load; this replaces the
   rewrite in the root `vercel.json`. Add a deploy pipeline (Amplify builds on
   push; S3 + CloudFront needs a GitHub Actions job: build, `s3 sync`,
   invalidate).
4. **`awsBackend.ts`** — implement `Backend` against the API and switch
   `src/lib/backend/index.ts`. Replace the `VITE_SUPABASE_*` variables with
   the API URL and auth settings.

## Cutover runbook

1. Provision RDS, apply nothing yet. Create the API login user and
   `grant menu_api to <user>` after step 3.
2. Announce a short freeze; ask editors to close the app.
3. `SUPABASE_DB_URL=… ./db/export-from-supabase.sh` then
   `AWS_DB_URL=… ./db/import-to-aws.sh`. Compare the printed counts.
   Feedback image files are not in the export: copy Supabase Storage bucket
   `share-feedback` to `s3://aio-assets-internal/ops-menu-manager/feedback/`
   keeping relative paths (the import already prefixes the keys).
4. Deploy the API and the frontend built with `awsBackend`.
5. Add the new domain's redirect URI in Entra ID; remove the Supabase one later.
6. Sign in as an admin and check: projects list, open/edit/save, a second
   browser sees the lock, Team screen, image upload.
7. Point the domain at AWS. Keep Supabase read-only for a week, then delete it
   along with `supabase/`, `src/lib/supabase.ts`, `supabaseBackend.ts`,
   `@supabase/supabase-js`, and `vercel.json`.

Everyone signs in again after cutover. Their accounts, roles and projects
carry over: the first sign-in links the existing user by email.
